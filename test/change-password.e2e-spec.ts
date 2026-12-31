import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import type { FastifyRequest } from 'fastify';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import request from 'supertest';
import { AuditRecorder } from '../src/audit-log/audit-recorder.service';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { CircuitSignupService } from '../src/auth/circuit-signup.service';
import type { JwtPayload } from '../src/auth/interfaces/jwt-payload.interface';
import { LoginThrottleService } from '../src/auth/login-throttle.service';
import { PasswordResetService } from '../src/auth/password-reset.service';
import { EmailSender } from '../src/common/email/email-sender';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { validationExceptionFactory } from '../src/common/validation/validation-exception.factory';
import { HashingService } from '../src/common/hashing/hashing.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';
import { watchContract } from './support/watch-contract';

const USER_ID = '1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d';
const PASSWORD_HASH = '$argon2id$v=19$m=65536,t=3,p=1$fakesalt$fakehash';

const USER: JwtPayload = {
  sub: USER_ID,
  email: 'coordenador@example.com',
  role: 'CIRCUIT_COORDINATOR',
  circuitId: '6f1c2a4e-8b3d-4c5e-9f60-1a2b3c4d5e6f',
  congregationId: null,
  sid: 'session-1',
};

const BODY = { currentPassword: 'SenhaAtual@123', newPassword: 'NovaSenha@12345' };

/**
 * Contrato HTTP da troca voluntária de senha (SUC-125): o corpo real dos erros
 * `401 INVALID_CURRENT_PASSWORD` e `429 PASSWORD_CHANGE_LOCKED`, depois de
 * passar pelo `AllExceptionsFilter`. O service é o de verdade; só o banco e o
 * Argon2 são simulados.
 */
describe('Troca voluntária de senha (e2e)', () => {
  let app: NestFastifyApplication;
  let expectContractRespected: () => void;
  let prisma: DeepMockProxy<PrismaClient>;
  let attempts: { createdAt: Date }[];
  let verify: jest.Mock;

  beforeEach(async () => {
    attempts = [];
    verify = jest.fn().mockResolvedValue(false);
    prisma = mockDeep<PrismaClient>();
    prisma.user.findUnique.mockResolvedValue({
      id: USER_ID,
      email: USER.email,
      name: 'Coordenador',
      isActive: true,
      passwordHash: PASSWORD_HASH,
      mustChangePassword: false,
    } as never);
    // A transação interativa roda sobre o mesmo mock, com as tentativas guardadas em memória.
    prisma.passwordChangeAttempt.findMany.mockImplementation((() => Promise.resolve(attempts)) as never);
    // Como o banco: as escritas da transação interativa só valem se o callback resolve; se rejeitar, somem.
    // Lançar a exceção dentro do callback faria o erro de senha nunca ser contado.
    let pending: { createdAt: Date }[] = [];
    prisma.passwordChangeAttempt.create.mockImplementation(((args: { data: { createdAt: Date } }) => {
      pending.push({ createdAt: args.data.createdAt });
      return Promise.resolve({});
    }) as never);
    prisma.$transaction.mockImplementation(async (arg: unknown) => {
      if (typeof arg !== 'function') {
        return Promise.all(arg as unknown[]);
      }
      pending = [];
      const result = await (arg as (tx: unknown) => Promise<unknown>)(prisma);
      attempts.push(...pending);
      return result;
    });

    const moduleFixture = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        AuthService,
        { provide: UsersService, useValue: {} },
        { provide: HashingService, useValue: { verify, hash: jest.fn() } },
        { provide: JwtService, useValue: { signAsync: jest.fn(), verifyAsync: jest.fn() } },
        {
          provide: ConfigService,
          useValue: { get: (key: string): string | undefined => ({ JWT_SECRET: 's', JWT_REFRESH_SECRET: 'r' })[key] },
        },
        { provide: PrismaService, useValue: { client: prisma } },
        { provide: AuditRecorder, useValue: { record: jest.fn().mockResolvedValue(undefined) } },
        { provide: EmailSender, useValue: { send: jest.fn().mockResolvedValue(undefined) } },
        { provide: LoginThrottleService, useValue: {} },
        { provide: PasswordResetService, useValue: {} },
        { provide: CircuitSignupService, useValue: {} },
      ],
    }).compile();

    app = moduleFixture.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    // Faz o papel do JwtAuthGuard: o `@CurrentUser` lê o usuário que o guard anexaria.
    app
      .getHttpAdapter()
      .getInstance()
      .addHook('onRequest', (req: FastifyRequest & { user?: JwtPayload }, _reply, done) => {
        req.user = USER;
        done();
      });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        exceptionFactory: validationExceptionFactory,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    expectContractRespected = watchContract(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    await app.close();
    expectContractRespected();
  });

  it('responde 401 INVALID_CURRENT_PASSWORD com as tentativas restantes no corpo', async () => {
    const response = await request(app.getHttpServer()).post('/auth/change-password').send(BODY).expect(401);

    expect(response.body).toEqual({
      statusCode: 401,
      code: 'INVALID_CURRENT_PASSWORD',
      message: 'Senha atual incorreta',
      error: 'Unauthorized',
      remainingAttempts: 4,
    });
  });

  it('responde 429 PASSWORD_CHANGE_LOCKED na quinta senha errada, com lockedUntil e retryAfterSeconds', async () => {
    const before = Date.now();

    await request(app.getHttpServer()).post('/auth/change-password').send(BODY).expect(401);
    await request(app.getHttpServer()).post('/auth/change-password').send(BODY).expect(401);
    await request(app.getHttpServer()).post('/auth/change-password').send(BODY).expect(401);
    await request(app.getHttpServer()).post('/auth/change-password').send(BODY).expect(401);
    const response = await request(app.getHttpServer()).post('/auth/change-password').send(BODY).expect(429);

    const body = response.body as { lockedUntil: string; retryAfterSeconds: number };
    expect(response.body).toEqual(
      expect.objectContaining({
        statusCode: 429,
        code: 'PASSWORD_CHANGE_LOCKED',
        error: 'Too Many Requests',
        lockedUntil: expect.any(String) as string,
        retryAfterSeconds: expect.any(Number) as number,
      }),
    );
    expect(new Date(body.lockedUntil).getTime()).toBeGreaterThan(before);
    expect(body.retryAfterSeconds).toBeGreaterThan(0);
    expect(body.retryAfterSeconds).toBeLessThanOrEqual(900);
  });

  it('continua em 429 na tentativa seguinte, sem aceitar nem a senha certa', async () => {
    attempts = Array.from({ length: 5 }, () => ({ createdAt: new Date() }));
    // Mesmo com a senha certa, a checagem do bloqueio vem antes da verificação.
    verify.mockResolvedValue(true);

    const response = await request(app.getHttpServer()).post('/auth/change-password').send(BODY).expect(429);

    expect((response.body as { code: string }).code).toBe('PASSWORD_CHANGE_LOCKED');
    expect(verify).not.toHaveBeenCalled();
  });
});
