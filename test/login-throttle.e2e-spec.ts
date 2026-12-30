import * as crypto from 'crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { LOGIN_THROTTLE } from '../src/auth/login-throttle.constants';
import { LoginThrottleService } from '../src/auth/login-throttle.service';
import { UserRole } from '../src/generated/prisma/enums';
import { createTestUser } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

type InjectResponse = Awaited<ReturnType<NestFastifyApplication['inject']>>;

const PASSWORD = 'SenhaForte@123';
const WRONG_PASSWORD = 'SenhaErrada@999';
const ACTIVE_EMAIL = 'ativo@suoac.test';
const OTHER_EMAIL = 'outra@suoac.test';
const DISABLED_EMAIL = 'desativado@suoac.test';
const INVITED_EMAIL = 'convidada@suoac.test';
const UNKNOWN_EMAIL = 'sem-conta@suoac.test';
const START = new Date('2026-12-30T15:00:00.000Z');
const FAILURES_UNTIL_WAIT = LOGIN_THROTTLE.WAIT_SECONDS_BY_FAILURE.findIndex((seconds) => seconds > 0) + 1;
const MAX_WAIT_SECONDS = Math.max(...LOGIN_THROTTLE.WAIT_SECONDS_BY_FAILURE);

/** Só o relógio é simulado; os timers seguem reais, porque o driver do banco e o Fastify dependem deles. */
const REAL_TIMERS = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout',
] as const;

describe('Espera crescente por conta no login (e2e)', () => {
  let ctx: TestAppContext;
  let addressCount = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await truncateAllTables(ctx.prisma);
    ctx.emails.clear();

    const circuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito SP-17', city: 'São Paulo', state: 'SP' },
    });
    const base = { circuitId: circuit.id, password: PASSWORD, role: UserRole.CIRCUIT_COORDINATOR };
    await createTestUser(ctx.prisma, ctx.hashing, { ...base, email: ACTIVE_EMAIL });
    await createTestUser(ctx.prisma, ctx.hashing, { ...base, email: OTHER_EMAIL });
    await createTestUser(ctx.prisma, ctx.hashing, { ...base, email: DISABLED_EMAIL, isActive: false });

    jest.useFakeTimers({ now: START, doNotFake: [...REAL_TIMERS] });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  afterAll(async () => {
    await ctx.close();
  });

  /** Cada chamada sai de um endereço diferente, para o limite por conta não depender do IP. */
  async function login(email: string, password: string): Promise<InjectResponse> {
    addressCount += 1;

    return ctx.app.inject({
      method: 'POST',
      url: '/auth/login',
      remoteAddress: `198.51.100.${(addressCount % 250) + 1}`,
      payload: { email, password },
    });
  }

  async function fail(email: string, times: number): Promise<InjectResponse[]> {
    const responses: InjectResponse[] = [];

    for (const _ of Array.from({ length: times })) {
      responses.push(await login(email, WRONG_PASSWORD));
    }

    return responses;
  }

  function advance(seconds: number): void {
    jest.setSystemTime(Date.now() + seconds * 1000);
  }

  function summarize(response: InjectResponse): Record<string, unknown> {
    return {
      status: response.statusCode,
      body: response.json<unknown>(),
      retryAfter: response.headers['retry-after'],
      headerNames: Object.keys(response.headers).sort(),
    };
  }

  it('deve conter erros vindos de endereços diferentes contra a mesma conta, com 429 e Retry-After', async () => {
    const failures = await fail(ACTIVE_EMAIL, FAILURES_UNTIL_WAIT);
    const throttled = await login(ACTIVE_EMAIL, WRONG_PASSWORD);

    expect(failures.map(({ statusCode }) => statusCode)).toEqual(failures.map(() => 401));
    expect(throttled.statusCode).toBe(429);
    expect(throttled.json()).toEqual({
      statusCode: 429,
      code: 'LOGIN_THROTTLED',
      message: 'Muitas tentativas de login. Aguarde antes de tentar novamente.',
      error: 'Too Many Requests',
      retryAfterSeconds: 15,
    });
    expect(throttled.headers['retry-after']).toBe('15');
  });

  it('deve responder igual, no mesmo ponto e com o mesmo trabalho, para conta ativa, desativada e inexistente', async () => {
    const verify = jest.spyOn(ctx.hashing, 'verify');

    const observe = async (email: string): Promise<unknown> => {
      jest.setSystemTime(START);
      verify.mockClear();
      const beforeWait = await fail(email, FAILURES_UNTIL_WAIT + 1);
      advance(15);
      const afterWait = await fail(email, 2);

      return { responses: [...beforeWait, ...afterWait].map(summarize), passwordChecks: verify.mock.calls.length };
    };

    const active = await observe(ACTIVE_EMAIL);

    expect(active).toMatchObject({ passwordChecks: FAILURES_UNTIL_WAIT + 1 });
    expect(await observe(DISABLED_EMAIL)).toEqual(active);
    expect(await observe(UNKNOWN_EMAIL)).toEqual(active);
  });

  it('deve recusar a senha certa durante a espera com a mesma resposta da errada e aceitá-la no fim do prazo', async () => {
    await fail(ACTIVE_EMAIL, FAILURES_UNTIL_WAIT);
    const wrong = await login(ACTIVE_EMAIL, WRONG_PASSWORD);
    const right = await login(ACTIVE_EMAIL, PASSWORD);

    expect(right.statusCode).toBe(429);
    expect(summarize(right)).toEqual(summarize(wrong));

    advance(14);
    expect((await login(ACTIVE_EMAIL, PASSWORD)).statusCode).toBe(429);
    advance(1);
    expect((await login(ACTIVE_EMAIL, PASSWORD)).statusCode).toBe(200);
  });

  it('deve aumentar a espera a cada erro até o teto, sem que tentativas na espera a prolonguem', async () => {
    await fail(ACTIVE_EMAIL, FAILURES_UNTIL_WAIT - 1);
    const waits: number[] = [];

    for (const _ of Array.from({ length: 6 })) {
      expect((await login(ACTIVE_EMAIL, WRONG_PASSWORD)).statusCode).toBe(401);
      const [first, second] = await fail(ACTIVE_EMAIL, 2);
      const { retryAfterSeconds } = first!.json<{ retryAfterSeconds: number }>();
      expect(second!.json()).toMatchObject({ retryAfterSeconds });
      waits.push(retryAfterSeconds);
      advance(retryAfterSeconds);
    }

    expect(waits).toEqual([15, 30, 60, 120, 120, 120]);
    expect(Math.max(...waits)).toBe(MAX_WAIT_SECONDS);
  });

  it('deve zerar a contagem com o login certo', async () => {
    await fail(ACTIVE_EMAIL, FAILURES_UNTIL_WAIT - 1);
    expect((await login(ACTIVE_EMAIL, PASSWORD)).statusCode).toBe(200);
    expect(await ctx.prisma.loginThrottle.count()).toBe(0);

    const failures = await fail(ACTIVE_EMAIL, FAILURES_UNTIL_WAIT);

    expect(failures.map(({ statusCode }) => statusCode)).toEqual(failures.map(() => 401));
  });

  it('deve recomeçar a contagem depois do tempo sem erros', async () => {
    await fail(ACTIVE_EMAIL, FAILURES_UNTIL_WAIT);
    advance(LOGIN_THROTTLE.RESET_MS / 1000);

    const failures = await fail(ACTIVE_EMAIL, FAILURES_UNTIL_WAIT);

    expect(failures.map(({ statusCode }) => statusCode)).toEqual(failures.map(() => 401));
    expect((await login(ACTIVE_EMAIL, WRONG_PASSWORD)).json()).toMatchObject({ retryAfterSeconds: 15 });
  });

  it('deve somar variações de caixa e espaço do mesmo e-mail e não afetar outra conta', async () => {
    await fail(ACTIVE_EMAIL, FAILURES_UNTIL_WAIT - 1);
    await login(`  ${ACTIVE_EMAIL.toUpperCase()} `, WRONG_PASSWORD);

    expect((await login(ACTIVE_EMAIL, PASSWORD)).statusCode).toBe(429);
    expect((await login(OTHER_EMAIL, PASSWORD)).statusCode).toBe(200);
  });

  it('deve deixar passar só o número de erros livres quando as requisições são simultâneas', async () => {
    const responses = await Promise.all(Array.from({ length: 20 }, () => login(ACTIVE_EMAIL, WRONG_PASSWORD)));
    const statuses = responses.map(({ statusCode }) => statusCode);

    expect(statuses.filter((status) => status === 401)).toHaveLength(FAILURES_UNTIL_WAIT);
    expect(statuses.filter((status) => status === 429)).toHaveLength(20 - FAILURES_UNTIL_WAIT);
  });

  it('deve manter a espera para outra instância da API, sem guardar o e-mail em claro', async () => {
    await fail(ACTIVE_EMAIL, FAILURES_UNTIL_WAIT);
    const secondInstance = await createTestApp();

    try {
      const response = await secondInstance.app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: ACTIVE_EMAIL, password: PASSWORD },
      });
      expect(response.statusCode).toBe(429);
    } finally {
      await secondInstance.close();
    }

    const rows = await ctx.prisma.loginThrottle.findMany();
    expect(rows).toEqual([
      { keyHash: expect.stringMatching(/^[0-9a-f]{64}$/) as string, failedAttempts: 5, lastFailedAt: START },
    ]);
  });

  it('deve purgar as contagens vencidas e manter as que ainda valem', async () => {
    await fail(UNKNOWN_EMAIL, 1);
    advance(LOGIN_THROTTLE.RESET_MS / 1000);
    await fail(ACTIVE_EMAIL, 1);

    await ctx.app.get(LoginThrottleService).handlePurgeCron();

    const rows = await ctx.prisma.loginThrottle.findMany();
    expect(rows.map(({ lastFailedAt }) => lastFailedAt)).toEqual([new Date()]);
  });

  it('deve liberar o login de quem redefine a senha pelo e-mail', async () => {
    const newPassword = 'NovaSenhaForte@456';
    await fail(ACTIVE_EMAIL, FAILURES_UNTIL_WAIT);
    await ctx.app.inject({
      method: 'POST',
      url: '/auth/password-reset-requests',
      payload: { email: ACTIVE_EMAIL },
    });
    await ctx.emails.waitForCount(1);
    const [message] = ctx.emails.messages;
    const token = /token=([0-9a-f]{64})/.exec(message!.text)?.[1];

    const reset = await ctx.app.inject({
      method: 'POST',
      url: '/auth/password-resets',
      payload: { token, newPassword },
    });

    expect(reset.statusCode).toBe(204);
    expect((await login(ACTIVE_EMAIL, newPassword)).statusCode).toBe(200);
  });

  it('deve somar os erros do aceite de convite aos do login e recusar os dois durante a espera', async () => {
    const { circuitId, id: createdById } = await ctx.prisma.user.findUniqueOrThrow({ where: { email: ACTIVE_EMAIL } });
    const current = await ctx.prisma.congregation.create({ data: { code: 'CONG-A', name: 'Centro', circuitId } });
    const invited = await ctx.prisma.congregation.create({ data: { code: 'CONG-B', name: 'Cambuí', circuitId } });
    const role = UserRole.CONGREGATION_COORDINATOR;
    await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId,
      congregationId: current.id,
      email: INVITED_EMAIL,
      password: PASSWORD,
      role,
    });
    const token = 'a'.repeat(64);
    await ctx.prisma.invitation.create({
      data: {
        name: 'Ana Souza',
        email: INVITED_EMAIL,
        phone: '19998123344',
        role,
        tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
        expiresAt: new Date(START.getTime() + 24 * 60 * 60 * 1000),
        circuitId,
        congregationId: invited.id,
        createdById,
      },
    });
    const accept = (password: string): Promise<InjectResponse> =>
      ctx.app.inject({
        method: 'POST',
        url: `/invitations/${token}/acceptances`,
        payload: { name: 'Ana Souza', phone: '19998123344', password },
      });

    await fail(INVITED_EMAIL, FAILURES_UNTIL_WAIT - 1);
    const lastFailure = await accept(WRONG_PASSWORD);
    const throttledAccept = await accept(PASSWORD);
    const throttledLogin = await login(INVITED_EMAIL, PASSWORD);

    expect(lastFailure.statusCode).toBe(401);
    expect(throttledAccept.statusCode).toBe(429);
    expect(throttledAccept.json()).toMatchObject({ code: 'LOGIN_THROTTLED', retryAfterSeconds: 15 });
    expect(throttledAccept.headers['retry-after']).toBe('15');
    expect(throttledLogin.statusCode).toBe(429);

    advance(15);
    expect((await accept(PASSWORD)).statusCode).toBe(201);
    expect(await ctx.prisma.loginThrottle.count()).toBe(0);
  });

  it('deve refazer o hash antigo no login certo sem derrubar as sessões abertas', async () => {
    const { default: argon2 } = await import('argon2');
    const oldHash = await argon2.hash(PASSWORD, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
      secret: Buffer.from(process.env.PASSWORD_PEPPER!, 'utf-8'),
    });
    await login(ACTIVE_EMAIL, PASSWORD);
    const before = await ctx.prisma.user.update({
      where: { email: ACTIVE_EMAIL },
      data: { passwordHash: oldHash },
    });

    expect((await login(ACTIVE_EMAIL, PASSWORD)).statusCode).toBe(200);

    const after = await ctx.prisma.user.findUniqueOrThrow({ where: { email: ACTIVE_EMAIL } });
    expect(after.passwordHash).not.toBe(oldHash);
    expect(ctx.hashing.needsRehash(after.passwordHash!)).toBe(false);
    expect(after.sessionVersion).toBe(before.sessionVersion);
    expect(after.passwordChangedAt).toEqual(before.passwordChangedAt);
    expect(await ctx.prisma.session.count({ where: { userId: after.id } })).toBe(2);
    expect((await login(ACTIVE_EMAIL, PASSWORD)).statusCode).toBe(200);
  });

  it('não deve desfazer a senha trocada enquanto o hash antigo era refeito', async () => {
    const changedHash = await ctx.hashing.hash('OutraSenha@789');
    jest.spyOn(ctx.hashing, 'needsRehash').mockReturnValue(true);
    // A troca entra depois de a senha ser conferida e antes de o hash refeito ser gravado.
    const hash = ctx.hashing.hash.bind(ctx.hashing);
    jest.spyOn(ctx.hashing, 'hash').mockImplementationOnce(async (password) => {
      await ctx.prisma.user.update({ where: { email: ACTIVE_EMAIL }, data: { passwordHash: changedHash } });
      return hash(password);
    });

    await login(ACTIVE_EMAIL, PASSWORD);

    const user = await ctx.prisma.user.findUniqueOrThrow({ where: { email: ACTIVE_EMAIL } });
    expect(user.passwordHash).toBe(changedHash);
  });
});
