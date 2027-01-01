import * as crypto from 'crypto';
import { Logger, UnauthorizedException, UnprocessableEntityException, HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import { EmailSender } from '../common/email/email-sender';
import { HashingService } from '../common/hashing/hashing.service';
import type { PrismaClient as PrismaClientType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import { AuthService } from './auth.service';
import { LoginThrottleService } from './login-throttle.service';

// ── Constants ────────────────────────────────────────────────────
const USER_ID = 'u1u2u3u4-0000-0000-0000-000000000001';
const CIRCUIT_ID = 'a1b2c3d4-0000-0000-0000-000000000001';
const CONGREGATION_ID = 'b1b2b3b4-0000-0000-0000-000000000001';
const FAKE_HASH = '$argon2id$v=19$m=65536,t=3,p=1$fakesalt$fakehash';
const FAKE_ACCESS_TOKEN = 'fake-access-token';
const FAKE_REFRESH_TOKEN = 'fake-refresh-token';
const SESSION_ID = 's1s2s3s4-0000-0000-0000-000000000001';

const NOW = new Date('2026-12-01T15:00:00.000Z');

// ── Helpers ──────────────────────────────────────────────────────
function buildUserForAuth(
  overrides: Partial<{
    id: string;
    phone: string | null;
    passwordHash: string | null;
    isActive: boolean;
    mustChangePassword: boolean;
    sessionVersion: number;
  }> = {},
): {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  passwordHash: string | null;
  role: string;
  isActive: boolean;
  mustChangePassword: boolean;
  sessionVersion: number;
  circuitId: string;
  congregationId: string | null;
  createdAt: Date;
  updatedAt: Date;
} {
  return {
    id: overrides.id ?? USER_ID,
    name: 'João Silva',
    email: 'joao@example.com',
    phone: overrides.phone ?? null,
    passwordHash: overrides.passwordHash ?? FAKE_HASH,
    role: 'CIRCUIT_COORDINATOR',
    isActive: overrides.isActive ?? true,
    mustChangePassword: overrides.mustChangePassword ?? false,
    sessionVersion: overrides.sessionVersion ?? 0,
    circuitId: CIRCUIT_ID,
    congregationId: CONGREGATION_ID,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function buildSession(
  overrides: Partial<{
    id: string;
    refreshTokenHash: string;
    extended: boolean;
    expiresAt: Date;
    isActive: boolean;
  }> = {},
): Record<string, unknown> {
  return {
    id: overrides.id ?? SESSION_ID,
    userId: USER_ID,
    refreshTokenHash: overrides.refreshTokenHash ?? hashOf(FAKE_REFRESH_TOKEN),
    extended: overrides.extended ?? false,
    expiresAt: overrides.expiresAt ?? new Date(Date.now() + 60_000),
    createdAt: new Date('2026-01-01T00:00:00Z'),
    lastUsedAt: new Date('2026-01-01T00:00:00Z'),
    user: buildUserForAuth({ isActive: overrides.isActive }),
  };
}

function hashOf(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// ── Test Suite ───────────────────────────────────────────────────
describe('AuthService', () => {
  let service: AuthService;
  let usersServiceMock: jest.Mocked<Pick<UsersService, 'findByEmailForAuth'>>;
  let hashingMock: jest.Mocked<Pick<HashingService, 'verify' | 'hash' | 'needsRehash'>>;
  let loginThrottleMock: { registerAttempt: jest.Mock; clear: jest.Mock; logKeyFor: jest.Mock };
  let jwtServiceMock: jest.Mocked<Pick<JwtService, 'signAsync' | 'verifyAsync'>>;
  let prismaMock: DeepMockProxy<PrismaClientType>;
  let auditMock: jest.Mocked<Pick<AuditRecorder, 'record'>>;
  let txMock: DeepMockProxy<PrismaClientType>;
  let committedAttempts: unknown[];
  let emailSenderMock: jest.Mocked<Pick<EmailSender, 'send'>>;

  beforeEach(async () => {
    usersServiceMock = {
      findByEmailForAuth: jest.fn(),
    };

    hashingMock = {
      // Default false: cobre o verify "dummy" de equalização de timing nos caminhos de falha.
      verify: jest.fn().mockResolvedValue(false),
      hash: jest.fn(),
      needsRehash: jest.fn().mockReturnValue(false),
    };

    loginThrottleMock = {
      registerAttempt: jest.fn().mockResolvedValue(undefined),
      clear: jest.fn().mockResolvedValue({ count: 0 }),
      logKeyFor: jest.fn().mockReturnValue('abc123def456'),
    };

    auditMock = {
      record: jest.fn().mockResolvedValue(undefined),
    };

    emailSenderMock = { send: jest.fn().mockResolvedValue(undefined) };

    jwtServiceMock = {
      signAsync: jest.fn(),
      verifyAsync: jest.fn(),
    };

    prismaMock = mockDeep<PrismaClientType>();
    // Padrões da tabela de sessões: sem excedente a podar, escrita aceita e transação que resolve as operações.
    prismaMock.session.findMany.mockResolvedValue([]);
    prismaMock.session.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.session.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.passwordChangeAttempt.findMany.mockResolvedValue([]);
    prismaMock.userCongregation.findMany.mockResolvedValue([]);
    // Cliente da transação interativa (lock + janela + erro da senha atual), separado do cliente global
    // para provar que essas leituras e escritas acontecem dentro da transação.
    txMock = mockDeep<PrismaClientType>();
    txMock.passwordChangeAttempt.findMany.mockResolvedValue([]);
    txMock.session.deleteMany.mockResolvedValue({ count: 0 });
    // A conta continua como foi lida quando a sessão é gravada.
    txMock.user.findFirst.mockResolvedValue({ id: USER_ID } as never);
    // Como o banco: as escritas da transação interativa só valem se o callback resolve. Se rejeitar,
    // são descartadas — então lançar a exceção dentro do callback desfaria o registro do erro.
    committedAttempts = [];
    prismaMock.$transaction.mockImplementation(async (operations: unknown) => {
      if (typeof operations !== 'function') {
        return Promise.all(operations as Promise<unknown>[]);
      }

      const pending: unknown[] = [];
      txMock.passwordChangeAttempt.create.mockImplementation(((args: unknown) => {
        pending.push(args);
        return Promise.resolve({});
      }) as never);

      const result = await (operations as (tx: unknown) => Promise<unknown>)(txMock);
      committedAttempts.push(...pending);
      return result;
    });

    const configMock = {
      get: jest.fn((key: string) => {
        const values: Record<string, string | number> = {
          JWT_SECRET: 'test-jwt-secret',
          JWT_REFRESH_SECRET: 'test-jwt-refresh-secret',
          JWT_EXPIRATION: 900,
          JWT_REFRESH_EXPIRATION: 604800,
          JWT_EXTENDED_REFRESH_EXPIRATION: 2592000,
        };
        return values[key];
      }),
    };

    const module = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: UsersService, useValue: usersServiceMock },
        { provide: HashingService, useValue: hashingMock },
        { provide: JwtService, useValue: jwtServiceMock },
        { provide: ConfigService, useValue: configMock },
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: AuditRecorder, useValue: auditMock },
        { provide: EmailSender, useValue: emailSenderMock },
        { provide: LoginThrottleService, useValue: loginThrottleMock },
      ],
    }).compile();

    service = module.get(AuthService);
  });

  // ── login ──────────────────────────────────────────────────────
  describe('login', () => {
    const loginDto = { email: 'joao@example.com', password: 'Senh@123!' };

    it.each([
      ['pela chave quando não há conta', null, 'chave=abc123def456'],
      ['pelo id quando a conta está inativa', buildUserForAuth({ isActive: false }), `userId=${USER_ID}`],
    ])('deve identificar o login recusado %s, sem o e-mail', async (_case, user, expected) => {
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      usersServiceMock.findByEmailForAuth.mockResolvedValue(user);

      await expect(service.login(loginDto)).rejects.toThrow(UnauthorizedException);

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(expected));
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(loginDto.email);
      warnSpy.mockRestore();
    });

    function arrangeLogin(): void {
      usersServiceMock.findByEmailForAuth.mockResolvedValue(buildUserForAuth());
      hashingMock.verify.mockResolvedValue(true);
      jwtServiceMock.signAsync.mockResolvedValueOnce(FAKE_ACCESS_TOKEN).mockResolvedValueOnce(FAKE_REFRESH_TOKEN);
    }

    it('deve retornar tokens e user sem passwordHash em login bem-sucedido', async () => {
      arrangeLogin();

      const result = await service.login(loginDto);

      expect(result.accessToken).toBe(FAKE_ACCESS_TOKEN);
      expect(result.refreshToken).toBe(FAKE_REFRESH_TOKEN);
      expect(result.user.id).toBe(USER_ID);
      expect(result.user).not.toHaveProperty('passwordHash');
    });

    it('deve lancar UnauthorizedException quando email nao existe', async () => {
      usersServiceMock.findByEmailForAuth.mockResolvedValue(null);

      await expect(service.login(loginDto)).rejects.toThrow(UnauthorizedException);
    });

    it('deve executar verify mesmo quando email nao existe (mitigacao de timing)', async () => {
      usersServiceMock.findByEmailForAuth.mockResolvedValue(null);

      await expect(service.login(loginDto)).rejects.toThrow(UnauthorizedException);
      expect(hashingMock.verify).toHaveBeenCalledTimes(1);
    });

    it('deve lancar UnauthorizedException quando usuario esta inativo', async () => {
      usersServiceMock.findByEmailForAuth.mockResolvedValue(buildUserForAuth({ isActive: false }));

      await expect(service.login(loginDto)).rejects.toThrow(UnauthorizedException);
    });

    it('deve lancar UnauthorizedException quando senha incorreta', async () => {
      usersServiceMock.findByEmailForAuth.mockResolvedValue(buildUserForAuth());
      hashingMock.verify.mockResolvedValue(false);

      await expect(service.login(loginDto)).rejects.toThrow(UnauthorizedException);
    });

    it('deve lancar UnauthorizedException quando usuario nao tem passwordHash', async () => {
      usersServiceMock.findByEmailForAuth.mockResolvedValue(buildUserForAuth({ passwordHash: null }));

      await expect(service.login(loginDto)).rejects.toThrow(UnauthorizedException);
    });

    it('deve chamar HashingService.verify com hash e senha', async () => {
      arrangeLogin();

      await service.login(loginDto);

      expect(hashingMock.verify).toHaveBeenCalledWith(FAKE_HASH, 'Senh@123!');
    });

    it('deve recusar na espera antes de buscar a conta e de conferir a senha', async () => {
      const throttled = new HttpException('em espera', 429);
      loginThrottleMock.registerAttempt.mockRejectedValue(throttled);

      await expect(service.login(loginDto)).rejects.toBe(throttled);
      expect(usersServiceMock.findByEmailForAuth).not.toHaveBeenCalled();
      expect(hashingMock.verify).not.toHaveBeenCalled();
    });

    it('deve contar a tentativa e zerar a contagem so no login certo', async () => {
      arrangeLogin();
      hashingMock.verify.mockResolvedValueOnce(false);

      await expect(service.login(loginDto)).rejects.toThrow(UnauthorizedException);
      expect(loginThrottleMock.registerAttempt).toHaveBeenCalledWith(loginDto.email);
      expect(loginThrottleMock.clear).not.toHaveBeenCalled();

      await service.login(loginDto);
      expect(loginThrottleMock.clear).toHaveBeenCalledWith(loginDto.email);
    });

    it('deve refazer o hash antigo condicionando a gravacao ao hash lido', async () => {
      arrangeLogin();
      hashingMock.needsRehash.mockReturnValue(true);
      hashingMock.hash.mockResolvedValue('hash-novo');
      prismaMock.user.updateMany.mockResolvedValue({ count: 1 });

      await service.login(loginDto);

      expect(prismaMock.user.updateMany).toHaveBeenCalledWith({
        where: { id: USER_ID, passwordHash: FAKE_HASH },
        data: { passwordHash: 'hash-novo' },
      });
    });

    it('nao deve refazer o hash que ja usa os parametros atuais', async () => {
      arrangeLogin();

      await service.login(loginDto);

      expect(hashingMock.hash).not.toHaveBeenCalled();
      expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
    });

    it('deve concluir o login mesmo quando a gravacao do hash novo falha', async () => {
      arrangeLogin();
      hashingMock.needsRehash.mockReturnValue(true);
      hashingMock.hash.mockResolvedValue('hash-novo');
      prismaMock.user.updateMany.mockRejectedValue(new Error('banco fora'));

      await expect(service.login(loginDto)).resolves.toMatchObject({ accessToken: FAKE_ACCESS_TOKEN });
    });

    it('deve abrir uma sessao nova com o hash SHA-256 do refresh token', async () => {
      arrangeLogin();

      await service.login(loginDto);

      expect(txMock.session.create).toHaveBeenCalledWith({
        data: {
          id: expect.any(String) as string,
          userId: USER_ID,
          refreshTokenHash: hashOf(FAKE_REFRESH_TOKEN),
          extended: false,
          expiresAt: expect.any(Date) as Date,
        },
      });
    });

    it('deve travar e conferir a conta de novo antes de gravar a sessao', async () => {
      arrangeLogin();

      await service.login(loginDto);

      expect(txMock.user.findFirst).toHaveBeenCalledWith({
        where: { id: USER_ID, isActive: true, sessionVersion: 0 },
        select: { id: true },
      });
      const lockOrder = txMock.$queryRaw.mock.invocationCallOrder[0]!;
      const readOrder = txMock.user.findFirst.mock.invocationCallOrder[0]!;
      const writeOrder = txMock.session.create.mock.invocationCallOrder[0]!;
      expect(lockOrder).toBeLessThan(readOrder);
      expect(readOrder).toBeLessThan(writeOrder);
    });

    it('deve recusar com 401, sem abrir sessao, quando a conta mudou durante o login', async () => {
      arrangeLogin();
      txMock.user.findFirst.mockResolvedValue(null);

      await expect(service.login(loginDto)).rejects.toThrow(new UnauthorizedException('Credenciais invalidas'));

      expect(txMock.session.create).not.toHaveBeenCalled();
    });

    it('deve nao mexer nas sessoes dos outros dispositivos ao entrar', async () => {
      arrangeLogin();

      await service.login(loginDto);

      // Só vencidas saem; nenhuma delas é filtrada por dispositivo.
      expect(prismaMock.session.deleteMany).not.toHaveBeenCalledWith({ where: { userId: USER_ID } });
    });

    it('deve apagar as sessoes vencidas do usuario ao entrar', async () => {
      arrangeLogin();

      await service.login(loginDto);

      expect(prismaMock.session.deleteMany).toHaveBeenCalledWith({
        where: { userId: USER_ID, expiresAt: { lte: expect.any(Date) as Date } },
      });
    });

    it('deve apagar as sessoes menos usadas quando passa de 10 dispositivos', async () => {
      arrangeLogin();
      prismaMock.session.findMany.mockResolvedValue([{ id: 'velha-1' }, { id: 'velha-2' }] as never);

      await service.login(loginDto);

      expect(prismaMock.session.findMany).toHaveBeenCalledWith({
        where: { userId: USER_ID },
        orderBy: { lastUsedAt: 'desc' },
        skip: 10,
        select: { id: true },
      });
      expect(prismaMock.session.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['velha-1', 'velha-2'] } } });
    });
  });

  // ── refreshTokens ─────────────────────────────────────────────
  describe('refreshTokens', () => {
    const refreshDto = { refreshToken: FAKE_REFRESH_TOKEN };

    function arrangeRefresh(session: Record<string, unknown> = buildSession()): void {
      jwtServiceMock.verifyAsync.mockResolvedValue({ sub: USER_ID, sid: SESSION_ID });
      prismaMock.session.findFirst.mockResolvedValue(session as never);
      jwtServiceMock.signAsync.mockResolvedValueOnce('new-access-token').mockResolvedValueOnce('new-refresh-token');
    }

    it('deve retornar novos tokens em refresh bem-sucedido', async () => {
      arrangeRefresh();

      const result = await service.refreshTokens(refreshDto);

      expect(result.accessToken).toBe('new-access-token');
      expect(result.refreshToken).toBe('new-refresh-token');
      expect(result.user.id).toBe(USER_ID);
    });

    it('deve lancar UnauthorizedException quando refresh token JWT invalido', async () => {
      jwtServiceMock.verifyAsync.mockRejectedValue(new Error('invalid token'));

      await expect(service.refreshTokens(refreshDto)).rejects.toThrow(UnauthorizedException);
    });

    it('deve recusar refresh emitido antes das sessoes por dispositivo (sem sid)', async () => {
      jwtServiceMock.verifyAsync.mockResolvedValue({ sub: USER_ID });

      await expect(service.refreshTokens(refreshDto)).rejects.toThrow(UnauthorizedException);
      expect(prismaMock.session.findFirst).not.toHaveBeenCalled();
    });

    it('deve procurar a sessao pelo sid e pelo dono do token', async () => {
      arrangeRefresh();

      await service.refreshTokens(refreshDto);

      expect(prismaMock.session.findFirst).toHaveBeenCalledWith({
        where: { id: SESSION_ID, userId: USER_ID },
        include: { user: true },
      });
    });

    it('deve lancar UnauthorizedException quando a sessao nao existe mais', async () => {
      jwtServiceMock.verifyAsync.mockResolvedValue({ sub: USER_ID, sid: SESSION_ID });
      prismaMock.session.findFirst.mockResolvedValue(null);

      await expect(service.refreshTokens(refreshDto)).rejects.toThrow(UnauthorizedException);
    });

    it('deve lancar UnauthorizedException quando usuario esta inativo', async () => {
      arrangeRefresh(buildSession({ isActive: false }));

      await expect(service.refreshTokens(refreshDto)).rejects.toThrow(UnauthorizedException);
    });

    it('deve lancar UnauthorizedException quando a sessao venceu', async () => {
      arrangeRefresh(buildSession({ expiresAt: new Date(Date.now() - 1000) }));

      await expect(service.refreshTokens(refreshDto)).rejects.toThrow(UnauthorizedException);
    });

    it('deve recusar sem apagar a sessao quando o hash nao bate (duas abas renovando juntas)', async () => {
      arrangeRefresh(buildSession({ refreshTokenHash: 'hash-diferente' }));

      await expect(service.refreshTokens(refreshDto)).rejects.toThrow(UnauthorizedException);
      expect(prismaMock.session.deleteMany).not.toHaveBeenCalled();
    });

    it('deve dar a cada refresh token um jti proprio, para a rotacao sempre mudar o hash', async () => {
      arrangeRefresh();
      await service.refreshTokens(refreshDto);
      arrangeRefresh();
      await service.refreshTokens(refreshDto);

      const jtis = jwtServiceMock.signAsync.mock.calls
        .map(([payload]) => (payload as { jti?: string }).jti)
        .filter((jti) => jti !== undefined);
      expect(new Set(jtis).size).toBe(2);
    });

    it('deve rotacionar o hash da sessao, so se ninguem a rotacionou antes', async () => {
      arrangeRefresh();

      await service.refreshTokens(refreshDto);

      expect(prismaMock.session.updateMany).toHaveBeenCalledWith({
        where: { id: SESSION_ID, refreshTokenHash: hashOf(FAKE_REFRESH_TOKEN) },
        data: {
          refreshTokenHash: hashOf('new-refresh-token'),
          expiresAt: expect.any(Date) as Date,
          lastUsedAt: expect.any(Date) as Date,
        },
      });
    });

    it('deve recusar quando dois refresh simultaneos disputam o mesmo token', async () => {
      arrangeRefresh();
      prismaMock.session.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.refreshTokens(refreshDto)).rejects.toThrow(UnauthorizedException);
    });
  });

  // ── logout ─────────────────────────────────────────────────────
  describe('logout', () => {
    it('deve apagar so a sessao do dispositivo de quem saiu', async () => {
      await service.logout(USER_ID, SESSION_ID);

      expect(prismaMock.session.deleteMany).toHaveBeenCalledWith({ where: { id: SESSION_ID, userId: USER_ID } });
    });

    it('deve nao apagar sessao nenhuma com access token anterior as sessoes por dispositivo (sem sid)', async () => {
      await expect(service.logout(USER_ID)).resolves.toBeUndefined();

      expect(prismaMock.session.deleteMany).not.toHaveBeenCalled();
    });

    it('deve ser idempotente quando a sessao ja nao existe', async () => {
      prismaMock.session.deleteMany.mockResolvedValue({ count: 0 });

      await expect(service.logout(USER_ID, 'sessao-inexistente')).resolves.toBeUndefined();
    });
  });

  // ── generateTokens ────────────────────────────────────────────
  describe('generateTokens (via login)', () => {
    function arrangeLogin(): void {
      usersServiceMock.findByEmailForAuth.mockResolvedValue(buildUserForAuth());
      hashingMock.verify.mockResolvedValue(true);
      jwtServiceMock.signAsync.mockResolvedValueOnce(FAKE_ACCESS_TOKEN).mockResolvedValueOnce(FAKE_REFRESH_TOKEN);
    }

    it('deve gerar access token com payload completo, incluindo o sid da sessao', async () => {
      arrangeLogin();

      await service.login({ email: 'joao@example.com', password: 'Senh@123!' });

      expect(jwtServiceMock.signAsync).toHaveBeenCalledWith(
        {
          sub: USER_ID,
          email: 'joao@example.com',
          role: 'CIRCUIT_COORDINATOR',
          circuitId: CIRCUIT_ID,
          congregationId: CONGREGATION_ID,
          congregationIds: [CONGREGATION_ID],
          mustChangePassword: false,
          sessionVersion: 0,
          sid: expect.any(String) as string,
        },
        { secret: 'test-jwt-secret', expiresIn: 900 },
      );
    });

    it('deve incluir todas as congregações ativas do circuito deduplicadas em congregationIds', async () => {
      const secondaryCongregationId = 'b1b2b3b4-0000-0000-0000-000000000002';
      prismaMock.userCongregation.findMany.mockResolvedValue([
        { congregationId: CONGREGATION_ID },
        { congregationId: secondaryCongregationId },
      ] as never);
      arrangeLogin();

      await service.login({ email: 'joao@example.com', password: 'Senh@123!' });

      expect(prismaMock.userCongregation.findMany).toHaveBeenCalledWith({
        where: {
          userId: USER_ID,
          congregation: { circuitId: CIRCUIT_ID, isActive: true },
        },
        select: { congregationId: true },
      });
      expect(jwtServiceMock.signAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          congregationId: CONGREGATION_ID,
          congregationIds: [CONGREGATION_ID, secondaryCongregationId],
        }),
        { secret: 'test-jwt-secret', expiresIn: 900 },
      );
    });

    it('deve gerar refresh token com sub, sid e um jti proprio', async () => {
      arrangeLogin();

      await service.login({ email: 'joao@example.com', password: 'Senh@123!' });

      expect(jwtServiceMock.signAsync).toHaveBeenCalledWith(
        { sub: USER_ID, sid: expect.any(String) as string, jti: expect.any(String) as string },
        { secret: 'test-jwt-refresh-secret', expiresIn: 604800 },
      );
    });

    it('deve usar o mesmo sid no access token, no refresh token e na linha da sessao', async () => {
      arrangeLogin();

      await service.login({ email: 'joao@example.com', password: 'Senh@123!' });

      const [accessPayload] = jwtServiceMock.signAsync.mock.calls[0]!;
      const [refreshPayload] = jwtServiceMock.signAsync.mock.calls[1]!;
      const created = txMock.session.create.mock.calls[0]![0] as { data: { id: string } };
      expect((accessPayload as { sid: string }).sid).toBe(created.data.id);
      expect((refreshPayload as { sid: string }).sid).toBe(created.data.id);
    });
  });

  // ── sessão estendida (manter conectado) ───────────────────────
  describe('sessão estendida', () => {
    function mockLogin(): void {
      usersServiceMock.findByEmailForAuth.mockResolvedValue(buildUserForAuth());
      hashingMock.verify.mockResolvedValue(true);
      jwtServiceMock.signAsync.mockResolvedValueOnce(FAKE_ACCESS_TOKEN).mockResolvedValueOnce(FAKE_REFRESH_TOKEN);
    }

    it('deve emitir sessão padrão quando rememberMe não é enviado', async () => {
      mockLogin();

      const result = await service.login({ email: 'joao@example.com', password: 'Senh@123!' });

      expect(result.extendedSession).toBe(false);
      expect(result.refreshExpiresIn).toBe(604800);
    });

    it('deve emitir refresh token de 30 dias e gravar a sessao como estendida com rememberMe', async () => {
      mockLogin();

      const result = await service.login({ email: 'joao@example.com', password: 'Senh@123!', rememberMe: true });

      expect(jwtServiceMock.signAsync).toHaveBeenCalledWith(
        { sub: USER_ID, sid: expect.any(String) as string, jti: expect.any(String) as string },
        { secret: 'test-jwt-refresh-secret', expiresIn: 2592000 },
      );
      expect(txMock.session.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ extended: true }) as object,
      });
      expect(result.extendedSession).toBe(true);
      expect(result.refreshExpiresIn).toBe(2592000);
    });

    it('deve marcar o access token como estendido para a troca de senha reemitir no mesmo modo', async () => {
      mockLogin();

      await service.login({ email: 'joao@example.com', password: 'Senh@123!', rememberMe: true });

      expect(jwtServiceMock.signAsync).toHaveBeenCalledWith(
        expect.objectContaining({ sub: USER_ID, extended: true }),
        expect.objectContaining({ secret: 'test-jwt-secret' }),
      );
    });

    it('deve manter a sessão estendida, lida da linha da sessao, ao renovar os tokens', async () => {
      jwtServiceMock.verifyAsync.mockResolvedValue({ sub: USER_ID, sid: SESSION_ID });
      prismaMock.session.findFirst.mockResolvedValue(buildSession({ extended: true }) as never);
      jwtServiceMock.signAsync.mockResolvedValueOnce('new-access-token').mockResolvedValueOnce('new-refresh-token');

      const result = await service.refreshTokens({ refreshToken: FAKE_REFRESH_TOKEN });

      expect(result.extendedSession).toBe(true);
      expect(jwtServiceMock.signAsync).toHaveBeenCalledWith(
        { sub: USER_ID, sid: SESSION_ID, jti: expect.any(String) as string },
        { secret: 'test-jwt-refresh-secret', expiresIn: 2592000 },
      );
    });

    it('deve manter a sessão padrão ao renovar uma sessao que nao e estendida', async () => {
      jwtServiceMock.verifyAsync.mockResolvedValue({ sub: USER_ID, sid: SESSION_ID });
      prismaMock.session.findFirst.mockResolvedValue(buildSession() as never);
      jwtServiceMock.signAsync.mockResolvedValueOnce('new-access-token').mockResolvedValueOnce('new-refresh-token');

      const result = await service.refreshTokens({ refreshToken: FAKE_REFRESH_TOKEN });

      expect(result.extendedSession).toBe(false);
      expect(result.refreshExpiresIn).toBe(604800);
    });

    it('deve manter o modo estendido ao trocar a senha', async () => {
      const user = buildUserForAuth({ mustChangePassword: true });
      prismaMock.user.findUnique.mockResolvedValue(user as never);
      hashingMock.verify.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      hashingMock.hash.mockResolvedValue('novo-hash');
      jwtServiceMock.signAsync.mockResolvedValueOnce('new-access-token').mockResolvedValueOnce('new-refresh-token');
      txMock.user.update.mockResolvedValue(user as never);

      const result = await service.changePassword(
        USER_ID,
        { currentPassword: '80275@Suoac', newPassword: 'NovaSenha@123' },
        true,
      );

      expect(result.extendedSession).toBe(true);
      expect(result.refreshExpiresIn).toBe(2592000);
    });
  });

  // ── getPasswordChangeContext ──────────────────────────────────
  describe('getPasswordChangeContext', () => {
    function arrangeContext(options: {
      passwordChangedAt?: Date | null;
      sessions?: { count: number; lastUsedAt: Date | null };
      attempts?: Date[];
    }): void {
      prismaMock.user.findUnique.mockResolvedValue({ passwordChangedAt: options.passwordChangedAt ?? null } as never);
      prismaMock.session.aggregate.mockResolvedValue({
        _count: { _all: options.sessions?.count ?? 0 },
        _max: { lastUsedAt: options.sessions?.lastUsedAt ?? null },
      } as never);
      prismaMock.passwordChangeAttempt.findMany.mockResolvedValue(
        (options.attempts ?? []).map((createdAt) => ({ createdAt })) as never,
      );
    }

    it('deve devolver o contexto zerado quando nao ha outras sessoes nem erros', async () => {
      arrangeContext({});

      const result = await service.getPasswordChangeContext(USER_ID, SESSION_ID, NOW);

      expect(result).toEqual({
        passwordChangedAt: null,
        otherActiveSessionsCount: 0,
        lastOtherSessionAt: null,
        lockedUntil: null,
        remainingAttempts: 5,
      });
    });

    it('deve contar so as outras sessoes ativas, excluindo a atual e as vencidas', async () => {
      arrangeContext({});

      await service.getPasswordChangeContext(USER_ID, SESSION_ID, NOW);

      expect(prismaMock.session.aggregate).toHaveBeenCalledWith({
        where: { userId: USER_ID, expiresAt: { gt: NOW }, id: { not: SESSION_ID } },
        _count: { _all: true },
        _max: { lastUsedAt: true },
      });
    });

    it('deve devolver a quantidade e o ultimo uso das outras sessoes', async () => {
      const lastUsedAt = new Date('2026-11-29T21:14:00.000Z');
      arrangeContext({ sessions: { count: 3, lastUsedAt } });

      const result = await service.getPasswordChangeContext(USER_ID, SESSION_ID, NOW);

      expect(result.otherActiveSessionsCount).toBe(3);
      expect(result.lastOtherSessionAt).toBe(lastUsedAt);
    });

    it('deve devolver a data da ultima troca de senha quando existe', async () => {
      const passwordChangedAt = new Date('2026-08-15T14:30:00.000Z');
      arrangeContext({ passwordChangedAt });

      const result = await service.getPasswordChangeContext(USER_ID, SESSION_ID, NOW);

      expect(result.passwordChangedAt).toBe(passwordChangedAt);
    });

    it('deve descontar as tentativas erradas da janela sem bloquear antes da quinta', async () => {
      arrangeContext({ attempts: [new Date('2026-12-01T14:50:00.000Z'), new Date('2026-12-01T14:55:00.000Z')] });

      const result = await service.getPasswordChangeContext(USER_ID, SESSION_ID, NOW);

      expect(result.remainingAttempts).toBe(3);
      expect(result.lockedUntil).toBeNull();
    });

    it('deve fixar o fim do bloqueio no erro que completa os 5 mais recentes quando ha mais de 5', async () => {
      arrangeContext({
        attempts: [
          new Date('2026-12-01T14:46:00.000Z'),
          new Date('2026-12-01T14:48:00.000Z'),
          new Date('2026-12-01T14:50:00.000Z'),
          new Date('2026-12-01T14:52:00.000Z'),
          new Date('2026-12-01T14:54:00.000Z'),
          new Date('2026-12-01T14:56:00.000Z'),
        ],
      });

      const result = await service.getPasswordChangeContext(USER_ID, SESSION_ID, NOW);

      expect(result.remainingAttempts).toBe(0);
      expect(result.lockedUntil).toEqual(new Date('2026-12-01T15:03:00.000Z'));
    });

    it('deve informar o bloqueio e zerar as tentativas restantes na quinta tentativa errada', async () => {
      arrangeContext({
        attempts: [
          new Date('2026-12-01T14:50:00.000Z'),
          new Date('2026-12-01T14:51:00.000Z'),
          new Date('2026-12-01T14:52:00.000Z'),
          new Date('2026-12-01T14:53:00.000Z'),
          new Date('2026-12-01T14:54:00.000Z'),
        ],
      });

      const result = await service.getPasswordChangeContext(USER_ID, SESSION_ID, NOW);

      expect(result.remainingAttempts).toBe(0);
      expect(result.lockedUntil).toEqual(new Date('2026-12-01T15:05:00.000Z'));
    });
  });

  // ── purgeStaleAttempts ─────────────────────────────────────────
  describe('purgeStaleAttempts', () => {
    it('deve apagar so os erros mais antigos que a retencao', async () => {
      jest.useFakeTimers().setSystemTime(NOW);
      try {
        prismaMock.passwordChangeAttempt.deleteMany.mockResolvedValue({ count: 2 });

        await service.purgeStaleAttempts();

        expect(prismaMock.passwordChangeAttempt.deleteMany).toHaveBeenCalledWith({
          where: { createdAt: { lt: new Date(NOW.getTime() - 24 * 60 * 60 * 1000) } },
        });
      } finally {
        jest.useRealTimers();
      }
    });

    it('nao deve deixar o cron estourar excecao quando o banco falha', async () => {
      prismaMock.passwordChangeAttempt.deleteMany.mockRejectedValue(new Error('conexao perdida'));

      await expect(service.handlePurgeCron()).resolves.toBeUndefined();
    });
  });

  // ── changePassword ────────────────────────────────────────────
  describe('changePassword', () => {
    const dto = { currentPassword: '80275@Suoac', newPassword: 'NovaSenha@123' };

    /**
     * O service incrementa a versão no banco e lê o valor de volta da escrita,
     * então o mock do `update` precisa devolver o usuário **já incrementado** —
     * é dele que sai a versão do token emitido.
     */
    function arrangeSuccess(overrides: { sessionVersion?: number; mustChangePassword?: boolean } = {}): void {
      const sessionVersion = overrides.sessionVersion ?? 0;
      const user = buildUserForAuth({ mustChangePassword: overrides.mustChangePassword ?? true, sessionVersion });
      prismaMock.user.findUnique.mockResolvedValue(user as never);
      hashingMock.verify.mockResolvedValueOnce(true).mockResolvedValueOnce(false); // atual ok, nova != atual
      hashingMock.hash.mockResolvedValue('novo-hash');
      jwtServiceMock.signAsync.mockResolvedValueOnce('new-access-token').mockResolvedValueOnce('new-refresh-token');
      txMock.user.update.mockResolvedValue({
        ...user,
        passwordHash: 'novo-hash',
        mustChangePassword: false,
        sessionVersion: sessionVersion + 1,
      } as never);
    }

    it('deve trocar a senha, zerar a flag e retornar novos tokens', async () => {
      arrangeSuccess();

      const result = await service.changePassword(USER_ID, dto);

      expect(result.accessToken).toBe('new-access-token');
      expect(result.refreshToken).toBe('new-refresh-token');
      expect(result.user.mustChangePassword).toBe(false);
    });

    it('deve persistir novo hash e zerar a flag de troca obrigatoria', async () => {
      arrangeSuccess();

      await service.changePassword(USER_ID, dto);

      expect(txMock.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: {
          passwordHash: 'novo-hash',
          mustChangePassword: false,
          passwordChangedAt: expect.any(Date) as Date,
          sessionVersion: { increment: 1 },
        },
      });
    });

    it('deve encerrar todas as sessoes do usuario na mesma transacao e abrir uma nova', async () => {
      arrangeSuccess();

      await service.changePassword(USER_ID, dto);

      // Três transações: a da senha atual (lock + janela), a da troca em si e a da sessão nova.
      expect(prismaMock.$transaction).toHaveBeenCalledTimes(3);
      expect(txMock.session.deleteMany).toHaveBeenCalledWith({ where: { userId: USER_ID } });
      expect(txMock.session.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: USER_ID, refreshTokenHash: hashOf('new-refresh-token') }) as object,
      });
    });

    it('deve delegar o incremento da versao ao banco, nao calcular em memoria', async () => {
      arrangeSuccess({ sessionVersion: 7 });

      await service.changePassword(USER_ID, dto);

      // Calcular `versao + 1` em memória faria duas trocas concorrentes lerem o
      // mesmo valor e gravarem o mesmo incremento, e a segunda não revogaria a
      // sessão da primeira.
      expect(txMock.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ sessionVersion: { increment: 1 } }) }),
      );
    });

    it('deve emitir o token novo com a versao que o banco devolveu, para a sessao atual sobreviver', async () => {
      arrangeSuccess({ sessionVersion: 7 });

      await service.changePassword(USER_ID, dto);

      expect(jwtServiceMock.signAsync).toHaveBeenCalledWith(
        expect.objectContaining({ sub: USER_ID, sessionVersion: 8 }),
        { secret: 'test-jwt-secret', expiresIn: 900 },
      );
    });

    it('deve emitir access token com mustChangePassword=false no payload', async () => {
      arrangeSuccess();

      await service.changePassword(USER_ID, dto);

      expect(jwtServiceMock.signAsync).toHaveBeenCalledWith(
        expect.objectContaining({ sub: USER_ID, mustChangePassword: false }),
        { secret: 'test-jwt-secret', expiresIn: 900 },
      );
    });

    it('deve gravar audit log de UPDATE no User', async () => {
      arrangeSuccess();

      await service.changePassword(USER_ID, dto);

      expect(auditMock.record).toHaveBeenCalledWith(
        txMock,
        expect.objectContaining({
          action: 'UPDATE',
          entity: 'User',
          entityId: USER_ID,
          userId: USER_ID,
          newValues: { mustChangePassword: false, revokeOtherSessions: true, revokedSessionsCount: 0 },
        }),
      );
    });

    it('deve devolver como revokedSessionsCount o que o delete das outras sessoes ativas apagou', async () => {
      arrangeSuccess();
      txMock.session.deleteMany.mockResolvedValueOnce({ count: 3 });

      const result = await service.changePassword(USER_ID, dto, false, SESSION_ID);

      expect(result.revokedSessionsCount).toBe(3);
      expect(txMock.session.deleteMany).toHaveBeenNthCalledWith(1, {
        where: { userId: USER_ID, expiresAt: { gt: expect.any(Date) as Date }, id: { not: SESSION_ID } },
      });
      expect(txMock.session.deleteMany).toHaveBeenNthCalledWith(2, { where: { userId: USER_ID } });
    });

    it('deve devolver changedAt igual ao passwordChangedAt gravado', async () => {
      arrangeSuccess();

      const result = await service.changePassword(USER_ID, dto);

      const data = (txMock.user.update.mock.calls[0]?.[0] as { data: { passwordChangedAt: Date } }).data;
      expect(result.changedAt).toBe(data.passwordChangedAt);
    });

    it('deve manter as outras sessoes, a versao da sessao e apagar so a sessao atual com revokeOtherSessions=false', async () => {
      arrangeSuccess();

      const result = await service.changePassword(USER_ID, { ...dto, revokeOtherSessions: false }, false, SESSION_ID);

      expect(result.revokedSessionsCount).toBe(0);
      expect(txMock.session.deleteMany).not.toHaveBeenCalledWith({ where: { userId: USER_ID } });
      expect(txMock.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: {
          passwordHash: 'novo-hash',
          mustChangePassword: false,
          passwordChangedAt: expect.any(Date) as Date,
        },
      });
      expect(txMock.session.deleteMany).toHaveBeenCalledWith({
        where: { userId: USER_ID, id: { in: [SESSION_ID] } },
      });
    });

    it('nao deve apagar sessao nenhuma com revokeOtherSessions=false quando o token nao traz sid', async () => {
      arrangeSuccess();

      await service.changePassword(USER_ID, { ...dto, revokeOtherSessions: false });

      expect(txMock.session.deleteMany).toHaveBeenCalledWith({ where: { userId: USER_ID, id: { in: [] } } });
    });

    it('deve limpar as tentativas de senha errada no sucesso', async () => {
      arrangeSuccess();

      await service.changePassword(USER_ID, dto);

      expect(txMock.passwordChangeAttempt.deleteMany).toHaveBeenCalledWith({ where: { userId: USER_ID } });
    });

    it('deve enviar o aviso de seguranca informando se as outras sessoes foram desconectadas', async () => {
      arrangeSuccess({ mustChangePassword: false });

      await service.changePassword(USER_ID, dto);

      expect(emailSenderMock.send).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'joao@example.com',
          subject: 'Sua senha foi alterada — SUOAC',
          text: expect.stringContaining('desconectados') as string,
        }),
      );
    });

    it('nao deve enviar o aviso na troca obrigatoria do primeiro acesso', async () => {
      arrangeSuccess({ mustChangePassword: true });

      await service.changePassword(USER_ID, dto);

      expect(emailSenderMock.send).not.toHaveBeenCalled();
    });

    it('nao deve falhar a troca quando o envio do aviso falha', async () => {
      arrangeSuccess({ mustChangePassword: false });
      emailSenderMock.send.mockRejectedValue(new Error('smtp fora do ar'));

      await expect(service.changePassword(USER_ID, dto)).resolves.toEqual(
        expect.objectContaining({ accessToken: 'new-access-token' }),
      );
    });

    describe('senha atual incorreta', () => {
      async function captureError(): Promise<HttpException> {
        const error = await service.changePassword(USER_ID, dto).catch((err: unknown) => err);
        return error as HttpException;
      }

      function arrangeWrongPassword(previousAttempts: Date[]): void {
        prismaMock.user.findUnique.mockResolvedValue(buildUserForAuth() as never);
        txMock.passwordChangeAttempt.findMany.mockResolvedValue(
          previousAttempts.map((createdAt) => ({ createdAt })) as never,
        );
        hashingMock.verify.mockResolvedValue(false);
      }

      it('deve registrar a tentativa e responder 401 com o codigo e as tentativas restantes', async () => {
        arrangeWrongPassword([]);

        const error = await captureError();

        expect(error).toBeInstanceOf(UnauthorizedException);
        expect(error.getResponse()).toEqual({
          statusCode: 401,
          code: 'INVALID_CURRENT_PASSWORD',
          message: 'Senha atual incorreta',
          error: 'Unauthorized',
          remainingAttempts: 4,
        });
        expect(txMock.passwordChangeAttempt.create).toHaveBeenCalledWith({
          data: { userId: USER_ID, createdAt: expect.any(Date) as Date },
        });
      });

      it('deve confirmar a gravacao do erro antes de lançar a excecao, em vez de desfazê-la', async () => {
        arrangeWrongPassword([]);

        await captureError();

        expect(committedAttempts).toEqual([{ data: { userId: USER_ID, createdAt: expect.any(Date) as Date } }]);
      });

      it('deve ler a janela, verificar a senha e gravar o erro dentro da transacao, sob lock por usuario', async () => {
        arrangeWrongPassword([]);

        await captureError();

        // O lock serializa pedidos simultaneos do mesmo usuario: sem ele, todos leem a mesma contagem.
        expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
        expect(txMock.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
          txMock.passwordChangeAttempt.findMany.mock.invocationCallOrder[0] as number,
        );
        expect(txMock.passwordChangeAttempt.findMany.mock.invocationCallOrder[0]).toBeLessThan(
          hashingMock.verify.mock.invocationCallOrder[0] as number,
        );
        expect(hashingMock.verify.mock.invocationCallOrder[0]).toBeLessThan(
          txMock.passwordChangeAttempt.create.mock.invocationCallOrder[0] as number,
        );
        expect(prismaMock.passwordChangeAttempt.findMany).not.toHaveBeenCalled();
        expect(prismaMock.passwordChangeAttempt.create).not.toHaveBeenCalled();
      });

      it('deve diminuir as tentativas restantes a cada erro', async () => {
        arrangeWrongPassword([new Date(Date.now() - 60_000), new Date(Date.now() - 30_000)]);

        const error = await captureError();

        expect((error.getResponse() as { remainingAttempts: number }).remainingAttempts).toBe(2);
      });

      it('deve responder 429 ja na quinta tentativa errada', async () => {
        const first = new Date(Date.now() - 10 * 60_000);
        arrangeWrongPassword([first, new Date(Date.now() - 8 * 60_000), new Date(Date.now() - 6 * 60_000), new Date()]);

        const error = await captureError();

        expect(error.getStatus()).toBe(429);
        expect(error.getResponse()).toEqual(
          expect.objectContaining({
            code: 'PASSWORD_CHANGE_LOCKED',
            lockedUntil: new Date(first.getTime() + 15 * 60_000).toISOString(),
          }),
        );
      });

      it('deve responder 429 sem verificar a senha enquanto o usuario esta bloqueado', async () => {
        const first = new Date(Date.now() - 5 * 60_000);
        arrangeWrongPassword([first, first, first, first, first]);

        const error = await captureError();

        expect(error.getStatus()).toBe(429);
        expect(hashingMock.verify).not.toHaveBeenCalled();
        expect(txMock.passwordChangeAttempt.create).not.toHaveBeenCalled();
      });

      it('deve considerar so os erros posteriores ao limite exato da janela de 15 minutos', async () => {
        jest.useFakeTimers().setSystemTime(NOW);
        try {
          arrangeWrongPassword([]);

          await captureError();

          expect(txMock.passwordChangeAttempt.findMany).toHaveBeenCalledWith({
            where: { userId: USER_ID, createdAt: { gt: new Date(NOW.getTime() - 15 * 60_000) } },
            orderBy: { createdAt: 'asc' },
            select: { createdAt: true },
          });
        } finally {
          jest.useRealTimers();
        }
      });

      it('deve informar o retryAfterSeconds exato ate o fim do bloqueio', async () => {
        jest.useFakeTimers().setSystemTime(NOW);
        try {
          const first = new Date(NOW.getTime() - 5 * 60_000);
          arrangeWrongPassword([first, first, first, first, first]);

          const error = await captureError();

          // Erros de 5 min atras: o bloqueio acaba em 10 min.
          expect((error.getResponse() as { retryAfterSeconds: number }).retryAfterSeconds).toBe(600);
        } finally {
          jest.useRealTimers();
        }
      });

      it('deve liberar o bloqueio quando o erro decisivo sai da janela, e nao o mais antigo, com mais de 5 erros', async () => {
        jest.useFakeTimers().setSystemTime(NOW);
        try {
          // 6 erros: o 2o (o que completa os 5 mais recentes) e o que define o fim do bloqueio.
          const attempts = [14, 12, 10, 8, 6, 4].map((minutes) => new Date(NOW.getTime() - minutes * 60_000));
          arrangeWrongPassword(attempts);

          const error = await captureError();

          expect(error.getResponse()).toEqual(
            expect.objectContaining({
              lockedUntil: new Date(NOW.getTime() + 3 * 60_000).toISOString(),
              retryAfterSeconds: 180,
            }),
          );
        } finally {
          jest.useRealTimers();
        }
      });
    });

    it('nao deve registrar tentativa quando a nova senha e igual a atual', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserForAuth() as never);
      hashingMock.verify.mockResolvedValueOnce(true).mockResolvedValueOnce(true);

      await expect(service.changePassword(USER_ID, dto)).rejects.toThrow(UnprocessableEntityException);
      expect(txMock.passwordChangeAttempt.create).not.toHaveBeenCalled();
    });

    it('deve lancar UnauthorizedException quando usuario nao existe', async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);

      await expect(service.changePassword(USER_ID, dto)).rejects.toThrow(UnauthorizedException);
    });

    it('deve lancar UnauthorizedException quando usuario esta inativo', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserForAuth({ isActive: false }) as never);

      await expect(service.changePassword(USER_ID, dto)).rejects.toThrow(UnauthorizedException);
    });

    it('deve lancar UnauthorizedException quando senha atual incorreta', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserForAuth() as never);
      hashingMock.verify.mockResolvedValue(false);

      await expect(service.changePassword(USER_ID, dto)).rejects.toThrow(UnauthorizedException);
    });

    it('deve lancar UnprocessableEntityException quando nova senha igual a atual', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserForAuth() as never);
      hashingMock.verify.mockResolvedValueOnce(true).mockResolvedValueOnce(true); // atual ok, nova == atual

      await expect(service.changePassword(USER_ID, dto)).rejects.toThrow(UnprocessableEntityException);
    });
  });
});
