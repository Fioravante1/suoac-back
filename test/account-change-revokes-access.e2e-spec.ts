import { createHash } from 'crypto';
import request from 'supertest';
import type { AuthResponse } from '../src/auth/interfaces/auth-response.interface';
import { UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables, waitForBlockedConnections } from './support/database';

const PASSWORD = 'SenhaForte@123';
const TARGET_EMAIL = 'alvo@suoac.test';
const BYSTANDER_EMAIL = 'outra-conta@suoac.test';
const ADMIN_EMAIL = 'circuito@suoac.test';

interface Scenario {
  circuitId: string;
  congregationId: string;
  otherCongregationId: string;
  targetId: string;
  bystanderId: string;
}

describe('Mudança na conta encerra o acesso na hora (e2e)', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await truncateAllTables(ctx.prisma);
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function seed(): Promise<Scenario> {
    const circuit = await ctx.prisma.circuit.create({ data: { name: 'SP-17', city: 'São Paulo', state: 'SP' } });
    const congregation = await ctx.prisma.congregation.create({
      data: { code: '1001', name: 'Vila Mariana', circuitId: circuit.id },
    });
    const otherCongregation = await ctx.prisma.congregation.create({
      data: { code: '1002', name: 'Cambuí', circuitId: circuit.id },
    });
    const createAccount = async (email: string, role: UserRole, congregationId: string | null): Promise<string> => {
      const user = await createTestUser(ctx.prisma, ctx.hashing, {
        circuitId: circuit.id,
        congregationId,
        email,
        password: PASSWORD,
        role,
      });
      return user.id;
    };

    await createAccount(ADMIN_EMAIL, UserRole.CIRCUIT_COORDINATOR, null);

    return {
      circuitId: circuit.id,
      congregationId: congregation.id,
      otherCongregationId: otherCongregation.id,
      targetId: await createAccount(TARGET_EMAIL, UserRole.CONGREGATION_COORDINATOR, congregation.id),
      bystanderId: await createAccount(BYSTANDER_EMAIL, UserRole.CONGREGATION_ASSISTANT, congregation.id),
    };
  }

  function get(path: string, { accessToken }: AuthResponse): request.Test {
    return request(ctx.app.getHttpServer()).get(path).set('Authorization', `Bearer ${accessToken}`);
  }

  function refresh({ refreshToken }: AuthResponse): request.Test {
    return request(ctx.app.getHttpServer()).post('/auth/refresh').send({ refreshToken });
  }

  async function expectAccessEnded(session: AuthResponse, { circuitId }: Scenario): Promise<void> {
    for (const path of ['/users/me', `/circuits/${circuitId}/passengers`]) {
      const response = await get(path, session).expect(401);
      expect(response.body).toMatchObject({ statusCode: 401 });
      expect(response.body).not.toHaveProperty('code');
    }
    await refresh(session).expect(401);
  }

  async function expectAccessKept(session: AuthResponse): Promise<void> {
    await get('/users/me', session).expect(200);
    await refresh(session).expect(200);
  }

  it('encerra todas as sessões da conta desativada, e só as dela', async () => {
    const scenario = await seed();
    const admin = await loginAs(ctx.app, ADMIN_EMAIL, PASSWORD);
    const phone = await loginAs(ctx.app, TARGET_EMAIL, PASSWORD);
    const laptop = await loginAs(ctx.app, TARGET_EMAIL, PASSWORD);
    const bystander = await loginAs(ctx.app, BYSTANDER_EMAIL, PASSWORD);

    await request(ctx.app.getHttpServer())
      .delete(`/users/${scenario.targetId}`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(204);

    await expectAccessEnded(phone, scenario);
    await expectAccessEnded(laptop, scenario);
    expect(await ctx.prisma.session.count({ where: { userId: scenario.targetId } })).toBe(0);
    await expectAccessKept(bystander);
    await expectAccessKept(admin);
  });

  it.each([
    ['o papel', (): object => ({ role: UserRole.CONGREGATION_ASSISTANT })],
    ['a congregação', ({ otherCongregationId }: Scenario): object => ({ congregationId: otherCongregationId })],
  ])('encerra o acesso ao mudar %s, e o login novo já traz os dados atuais', async (_field, buildBody) => {
    const scenario = await seed();
    const admin = await loginAs(ctx.app, ADMIN_EMAIL, PASSWORD);
    const target = await loginAs(ctx.app, TARGET_EMAIL, PASSWORD);
    const bystander = await loginAs(ctx.app, BYSTANDER_EMAIL, PASSWORD);
    const body = buildBody(scenario);

    await request(ctx.app.getHttpServer())
      .patch(`/users/${scenario.targetId}`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send(body)
      .expect(200);

    await expectAccessEnded(target, scenario);
    await expectAccessKept(bystander);

    const renewed = await loginAs(ctx.app, TARGET_EMAIL, PASSWORD);
    expect(renewed.user).toMatchObject(body);
    await expectAccessKept(renewed);
  });

  it('mantém a sessão quando o PATCH repete o papel e a congregação atuais', async () => {
    const scenario = await seed();
    const admin = await loginAs(ctx.app, ADMIN_EMAIL, PASSWORD);
    const target = await loginAs(ctx.app, TARGET_EMAIL, PASSWORD);

    await request(ctx.app.getHttpServer())
      .patch(`/users/${scenario.targetId}`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({
        name: 'Nome Novo',
        role: UserRole.CONGREGATION_COORDINATOR,
        congregationId: scenario.congregationId,
      })
      .expect(200);

    await expectAccessKept(target);
  });

  it('recusa o token de conta inativa mesmo quando só o isActive mudou no banco', async () => {
    const scenario = await seed();
    const target = await loginAs(ctx.app, TARGET_EMAIL, PASSWORD);

    await ctx.prisma.user.update({ where: { id: scenario.targetId }, data: { isActive: false } });

    await expectAccessEnded(target, scenario);
  });

  describe('com login e renovação no meio da mudança', () => {
    interface Race {
      changeStatus: number;
      loginStatus: number;
      /** Sessões que a pessoa tem em mãos no fim: a antiga e, se saíram, a do login e a renovada. */
      sessions: AuthResponse[];
    }

    async function settle(pending: request.Test): Promise<{ status: number; body: AuthResponse }> {
      const { status, body } = await pending;

      return { status, body: body as AuthResponse };
    }

    /**
     * Segura a sessão antiga: a mudança para depois de gravar a conta e antes de confirmar. Nesse intervalo
     * a pessoa entra de novo e renova a sessão antiga, ainda lendo a conta como era; o login espera a mudança.
     */
    async function raceWithChange(target: AuthResponse, change: request.Test): Promise<Race> {
      const [{ pendingChange }, { pendingRefresh }, { pendingLogin }] = await ctx.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM sessions FOR UPDATE`;
          const pendingChange = change.then(({ status }) => status);
          await waitForBlockedConnections(ctx.prisma, 1);
          const pendingLogin = settle(
            request(ctx.app.getHttpServer()).post('/auth/login').send({ email: TARGET_EMAIL, password: PASSWORD }),
          );
          await waitForBlockedConnections(ctx.prisma, 2);
          const pendingRefresh = settle(refresh(target));
          await waitForBlockedConnections(ctx.prisma, 3);

          // Embrulhadas, para a transação terminar sem esperar por elas.
          return [{ pendingChange }, { pendingRefresh }, { pendingLogin }] as const;
        },
        { timeout: 15_000 },
      );
      const [changeStatus, login, renewed] = await Promise.all([pendingChange, pendingLogin, pendingRefresh]);
      const issued = [login, renewed].filter(({ status }) => status === 200).map(({ body }) => body);

      return { changeStatus, loginStatus: login.status, sessions: [target, ...issued] };
    }

    function asAdmin(method: 'patch' | 'delete', id: string, { accessToken }: AuthResponse): request.Test {
      return request(ctx.app.getHttpServer())[method](`/users/${id}`).set('Authorization', `Bearer ${accessToken}`);
    }

    it('nenhuma sessão da conta desativada continua valendo', async () => {
      const scenario = await seed();
      const target = await loginAs(ctx.app, TARGET_EMAIL, PASSWORD);
      const admin = await loginAs(ctx.app, ADMIN_EMAIL, PASSWORD);

      const race = await raceWithChange(target, asAdmin('delete', scenario.targetId, admin));

      expect(race).toMatchObject({ changeStatus: 204, loginStatus: 401 });
      for (const session of race.sessions) {
        await expectAccessEnded(session, scenario);
      }
    });

    it('o papel antigo não vale em nenhuma sessão', async () => {
      const scenario = await seed();
      const target = await loginAs(ctx.app, TARGET_EMAIL, PASSWORD);
      const admin = await loginAs(ctx.app, ADMIN_EMAIL, PASSWORD);
      const role = UserRole.CONGREGATION_ASSISTANT;

      const race = await raceWithChange(target, asAdmin('patch', scenario.targetId, admin).send({ role }));

      expect(race).toMatchObject({ changeStatus: 200, loginStatus: 401 });
      for (const session of race.sessions) {
        await get('/users/me', session).expect(401);
      }
      await refresh(target).expect(401);

      const { user } = await loginAs(ctx.app, TARGET_EMAIL, PASSWORD);
      expect(user.role).toBe(role);
    });

    it('a senha antiga não abre sessão que sobreviva à redefinição', async () => {
      const scenario = await seed();
      const target = await loginAs(ctx.app, TARGET_EMAIL, PASSWORD);
      const token = 'a'.repeat(64);
      const newPassword = 'OutraSenha@456';
      await ctx.prisma.passwordResetRequest.create({
        data: {
          email: TARGET_EMAIL,
          userId: scenario.targetId,
          tokenHash: createHash('sha256').update(token).digest('hex'),
          expiresAt: new Date(Date.now() + 60_000),
        },
      });

      const race = await raceWithChange(
        target,
        request(ctx.app.getHttpServer()).post('/auth/password-resets').send({ token, newPassword }),
      );

      expect(race).toMatchObject({ changeStatus: 204, loginStatus: 401 });
      for (const session of race.sessions) {
        await expectAccessEnded(session, scenario);
      }
      await expectAccessKept(await loginAs(ctx.app, TARGET_EMAIL, newPassword));
    });
  });
});
