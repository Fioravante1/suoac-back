import { type CanActivate, type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import request from 'supertest';
import { AuditLogService } from '../audit-log/audit-log.service';
import { MustChangePasswordGuard } from '../auth/guards/must-change-password.guard';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { HashingService } from '../common/hashing/hashing.service';
import { createHttpContractApp } from '../common/http-testing/create-http-contract-app';
import type { PrismaClient, User } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const CIRCUIT_ID = '22222222-2222-4222-8222-222222222222';

let activeCaller: JwtPayload | null = null;

class DynamicAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (!activeCaller) {
      throw new UnauthorizedException('Token de acesso ausente ou inválido');
    }

    const req = context.switchToHttp().getRequest<{ user?: JwtPayload }>();
    req.user = activeCaller;
    return true;
  }
}

function buildCaller(overrides: Partial<JwtPayload> = {}): JwtPayload {
  return {
    sub: overrides.sub ?? USER_ID,
    email: overrides.email ?? 'marcos.oliveira@exemplo.com',
    role: overrides.role ?? 'CIRCUIT_COORDINATOR',
    circuitId: overrides.circuitId ?? CIRCUIT_ID,
    congregationId: overrides.congregationId ?? null,
    mustChangePassword: overrides.mustChangePassword ?? false,
  };
}

function buildStoredUser(overrides: Partial<User> = {}): User {
  return {
    id: overrides.id ?? USER_ID,
    name: overrides.name ?? 'Marcos Oliveira',
    email: overrides.email ?? 'marcos.oliveira@exemplo.com',
    phone: overrides.phone !== undefined ? overrides.phone : '19998765432',
    passwordHash: 'hashed',
    sessionVersion: 0,
    role: overrides.role ?? 'CIRCUIT_COORDINATOR',
    isActive: true,
    mustChangePassword: false,
    termsAcceptedAt: null,
    termsVersion: null,
    passwordChangedAt: null,
    circuitId: CIRCUIT_ID,
    congregationId: null,
    createdAt: new Date('2026-01-15T10:30:00.000Z'),
    updatedAt: new Date('2026-12-22T14:00:00.000Z'),
  };
}

describe('UsersController — contrato HTTP de /users/me (SUC-124)', () => {
  let app: NestFastifyApplication;
  let prismaMock: DeepMockProxy<PrismaClient>;

  beforeAll(async () => {
    prismaMock = mockDeep<PrismaClient>();

    app = await createHttpContractApp({
      controllers: [UsersController],
      providers: [
        UsersService,
        { provide: APP_GUARD, useClass: DynamicAuthGuard },
        { provide: APP_GUARD, useClass: MustChangePasswordGuard },
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: HashingService, useValue: { hash: jest.fn() } },
        { provide: AuditLogService, useValue: { log: jest.fn().mockResolvedValue(undefined) } },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    activeCaller = buildCaller();
  });

  it('deve atualizar nome aparado e celular normalizado em PATCH /users/me', async () => {
    const existing = buildStoredUser();
    const updated = buildStoredUser({ name: 'Marcos A. Oliveira', phone: '19997120045' });
    prismaMock.user.findUnique.mockResolvedValueOnce(existing);
    prismaMock.user.update.mockResolvedValueOnce(updated);

    const response = await request(app.getHttpServer())
      .patch('/users/me')
      .send({ name: '  Marcos A. Oliveira  ', phone: '(19) 99712-0045' })
      .expect(200);

    expect(response.body).toMatchObject({
      id: USER_ID,
      name: 'Marcos A. Oliveira',
      phone: '19997120045',
    });
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { name: 'Marcos A. Oliveira', phone: '19997120045' },
    });
  });

  it('deve retornar 400 com fields quando name é nulo, vazio, curto ou longo demais', async () => {
    const nullResponse = await request(app.getHttpServer()).patch('/users/me').send({ name: null }).expect(400);
    expect(nullResponse.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      fields: expect.arrayContaining([{ field: 'name', message: 'Informe seu nome.' }]) as unknown,
    });

    const blankResponse = await request(app.getHttpServer()).patch('/users/me').send({ name: '   ' }).expect(400);
    expect(blankResponse.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      fields: expect.arrayContaining([{ field: 'name', message: 'Informe seu nome.' }]) as unknown,
    });

    const shortResponse = await request(app.getHttpServer()).patch('/users/me').send({ name: 'A' }).expect(400);
    expect(shortResponse.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      fields: [{ field: 'name', message: 'O nome deve ter entre 2 e 150 caracteres.' }],
    });

    const longResponse = await request(app.getHttpServer())
      .patch('/users/me')
      .send({ name: 'A'.repeat(151) })
      .expect(400);
    expect(longResponse.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      fields: [{ field: 'name', message: 'O nome deve ter entre 2 e 150 caracteres.' }],
    });

    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it('deve retornar 400 com fields para phone inválido e para propriedades extras não permitidas', async () => {
    const badPhone = await request(app.getHttpServer()).patch('/users/me').send({ phone: '(19) 9987' }).expect(400);
    expect(badPhone.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      fields: [{ field: 'phone', message: 'O celular deve ter DDD e 8 ou 9 dígitos' }],
    });

    const extraField = await request(app.getHttpServer())
      .patch('/users/me')
      .send({ email: 'outro@exemplo.com' })
      .expect(400);
    expect(extraField.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      fields: expect.arrayContaining([expect.objectContaining({ field: 'email' })]) as unknown,
    });
  });

  it('deve retornar 401 em GET e PATCH /users/me quando não há autenticação', async () => {
    activeCaller = null;

    await request(app.getHttpServer()).get('/users/me').expect(401);
    await request(app.getHttpServer()).patch('/users/me').send({ name: 'Marcos' }).expect(401);
  });

  it('deve retornar 403 em GET e PATCH /users/me quando mustChangePassword está ativo', async () => {
    activeCaller = buildCaller({ mustChangePassword: true });

    const getRes = await request(app.getHttpServer()).get('/users/me').expect(403);
    expect(getRes.body).toMatchObject({
      statusCode: 403,
      message: 'Troca de senha obrigatória no primeiro acesso',
    });

    const patchRes = await request(app.getHttpServer()).patch('/users/me').send({ name: 'Marcos' }).expect(403);
    expect(patchRes.body).toMatchObject({
      statusCode: 403,
      message: 'Troca de senha obrigatória no primeiro acesso',
    });
  });

  it('deve retornar 404 em GET e PATCH /users/me quando o usuário do token não existe', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);

    const getRes = await request(app.getHttpServer()).get('/users/me').expect(404);
    expect(getRes.body).toMatchObject({
      statusCode: 404,
      message: 'Usuario nao encontrado',
    });

    const patchRes = await request(app.getHttpServer()).patch('/users/me').send({ name: 'Marcos' }).expect(404);
    expect(patchRes.body).toMatchObject({
      statusCode: 404,
      message: 'Usuario nao encontrado',
    });
  });
});
