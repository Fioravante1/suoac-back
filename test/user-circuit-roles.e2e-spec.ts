import request from 'supertest';
import type { Circuit, User, UserCongregation } from '../src/generated/prisma/client';
import { UserRole } from '../src/generated/prisma/enums';
import type { UserResponse } from '../src/users/interfaces/user-response.interface';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables, waitForBlockedConnections } from './support/database';

const PASSWORD = 'SenhaForte@123';
const ALL_ROLES = Object.values(UserRole);
const CIRCUIT_ROLES = [UserRole.CIRCUIT_COORDINATOR, UserRole.CIRCUIT_ASSISTANT];
const CONGREGATION_ROLES = [UserRole.CONGREGATION_COORDINATOR, UserRole.CONGREGATION_ASSISTANT];

interface Snapshot {
  users: User[];
  links: UserCongregation[];
  circuits: Circuit[];
}

interface Scenario {
  circuitId: string;
  congregationId: string;
  otherCongregationId: string;
  foreignCircuitId: string;
  foreignUserId: string;
  /** Uma conta por papel, no mesmo circuito. */
  userIds: Record<UserRole, string>;
}

describe('Papéis nas rotas de usuários e de circuitos (e2e)', () => {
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

  const emailOf = (role: UserRole): string => `${role.toLowerCase()}@suoac.test`;

  async function seed(): Promise<Scenario> {
    const [circuit, foreignCircuit] = await Promise.all([
      ctx.prisma.circuit.create({ data: { name: 'SP-17', city: 'São Paulo', state: 'SP' } }),
      ctx.prisma.circuit.create({ data: { name: 'SP-18', city: 'Campinas', state: 'SP' } }),
    ]);
    const [congregation, otherCongregation] = await Promise.all([
      ctx.prisma.congregation.create({ data: { code: '1001', name: 'Vila Mariana', circuitId: circuit.id } }),
      ctx.prisma.congregation.create({ data: { code: '1002', name: 'Cambuí', circuitId: circuit.id } }),
    ]);

    const createAccount = async (role: UserRole): Promise<[UserRole, string]> => {
      const congregationId = CIRCUIT_ROLES.some((circuitRole) => circuitRole === role) ? null : congregation.id;
      const user = await createTestUser(ctx.prisma, ctx.hashing, {
        circuitId: circuit.id,
        congregationId,
        email: emailOf(role),
        password: PASSWORD,
        role,
      });
      if (congregationId) {
        await ctx.prisma.userCongregation.create({ data: { userId: user.id, congregationId, role } });
      }
      return [role, user.id];
    };

    const accounts = await Promise.all(ALL_ROLES.map(createAccount));
    const foreignUser = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: foreignCircuit.id,
      email: 'outro-circuito@suoac.test',
      password: PASSWORD,
      role: UserRole.CONGREGATION_ASSISTANT,
    });

    return {
      circuitId: circuit.id,
      congregationId: congregation.id,
      otherCongregationId: otherCongregation.id,
      foreignCircuitId: foreignCircuit.id,
      foreignUserId: foreignUser.id,
      userIds: Object.fromEntries(accounts) as Record<UserRole, string>,
    };
  }

  async function tokenOf(role: UserRole): Promise<string> {
    return (await loginAs(ctx.app, emailOf(role), PASSWORD)).accessToken;
  }

  function send(token: string, method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object): request.Test {
    const pending = request(ctx.app.getHttpServer())[method](path).set('Authorization', `Bearer ${token}`);
    return body ? pending.send(body) : pending;
  }

  async function snapshot(): Promise<Snapshot> {
    const [users, links, circuits] = await Promise.all([
      ctx.prisma.user.findMany({ orderBy: { id: 'asc' } }),
      ctx.prisma.userCongregation.findMany({ orderBy: { id: 'asc' } }),
      ctx.prisma.circuit.findMany({ orderBy: { id: 'asc' } }),
    ]);
    return { users, links, circuits };
  }

  function newUser(role: UserRole, congregationId: string): object {
    return { name: 'Conta Nova', email: 'nova@suoac.test', password: PASSWORD, role, congregationId };
  }

  it.each(CONGREGATION_ROLES)('responde 403 a %s nas rotas do circuito, e nada muda no banco', async (role) => {
    const { circuitId, congregationId, userIds } = await seed();
    const token = await tokenOf(role);
    const before = await snapshot();
    const targets = Object.values(userIds);

    await send(token, 'get', `/circuits/${circuitId}/users`).expect(403);
    await send(token, 'patch', `/circuits/${circuitId}`, { name: 'Outro nome' }).expect(403);
    for (const newRole of ALL_ROLES) {
      await send(token, 'post', `/circuits/${circuitId}/users`, newUser(newRole, congregationId)).expect(403);
    }
    for (const id of targets) {
      await send(token, 'get', `/users/${id}`).expect(403);
      await send(token, 'patch', `/users/${id}`, { name: 'Outro', password: 'OutraSenha@123' }).expect(403);
      await send(token, 'patch', `/users/${id}`, { role: UserRole.CIRCUIT_COORDINATOR }).expect(403);
      await send(token, 'delete', `/users/${id}`).expect(403);
    }

    expect(await snapshot()).toEqual(before);
  });

  it.each(CIRCUIT_ROLES)(
    'permite a %s listar, criar, alterar e desativar contas e alterar o circuito',
    async (role) => {
      const { circuitId, congregationId } = await seed();
      const token = await tokenOf(role);

      const list = await send(token, 'get', `/circuits/${circuitId}/users`).expect(200);
      expect((list.body as { data: UserResponse[] }).data).toHaveLength(ALL_ROLES.length);

      const created = await send(
        token,
        'post',
        `/circuits/${circuitId}/users`,
        newUser(UserRole.CONGREGATION_COORDINATOR, congregationId),
      ).expect(201);
      const { id } = created.body as UserResponse;
      expect(created.body).toMatchObject({ role: UserRole.CONGREGATION_COORDINATOR, mustChangePassword: true });

      const found = await send(token, 'get', `/users/${id}`).expect(200);
      expect(found.body).toMatchObject({ id });

      const updated = await send(token, 'patch', `/users/${id}`, { name: 'Nome Corrigido' }).expect(200);
      expect(updated.body).toMatchObject({ id, name: 'Nome Corrigido' });

      await send(token, 'delete', `/users/${id}`).expect(204);
      expect(await ctx.prisma.user.findUniqueOrThrow({ where: { id } })).toMatchObject({ isActive: false });

      const circuit = await send(token, 'patch', `/circuits/${circuitId}`, { city: 'Santos' }).expect(200);
      expect(circuit.body).toMatchObject({ id: circuitId, city: 'Santos' });
    },
  );

  it('não deixa o assistente do circuito administrar a conta nem o papel do coordenador do circuito', async () => {
    const { circuitId, congregationId, userIds } = await seed();
    const secondAssistant = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId,
      email: 'segundo-assistente@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_ASSISTANT,
    });
    const token = await tokenOf(UserRole.CIRCUIT_ASSISTANT);
    const before = await snapshot();
    const coordinatorPath = `/users/${userIds.CIRCUIT_COORDINATOR}`;
    const promotion = { role: UserRole.CIRCUIT_COORDINATOR };

    await send(token, 'patch', coordinatorPath, { name: 'Outro' }).expect(403);
    await send(token, 'patch', coordinatorPath, { password: 'OutraSenha@123' }).expect(403);
    await send(token, 'patch', coordinatorPath, { role: UserRole.CIRCUIT_ASSISTANT }).expect(403);
    await send(token, 'delete', coordinatorPath).expect(403);

    await send(
      token,
      'post',
      `/circuits/${circuitId}/users`,
      newUser(UserRole.CIRCUIT_COORDINATOR, congregationId),
    ).expect(403);
    await send(token, 'patch', `/users/${secondAssistant.id}`, promotion).expect(403);
    await send(token, 'patch', `/users/${userIds.CONGREGATION_COORDINATOR}`, promotion).expect(403);

    expect(await snapshot()).toEqual(before);
  });

  it('permite ao coordenador do circuito administrar o papel de coordenador do circuito', async () => {
    const { circuitId, congregationId, userIds } = await seed();
    const token = await tokenOf(UserRole.CIRCUIT_COORDINATOR);

    const created = await send(
      token,
      'post',
      `/circuits/${circuitId}/users`,
      newUser(UserRole.CIRCUIT_COORDINATOR, congregationId),
    ).expect(201);
    await send(token, 'delete', `/users/${(created.body as UserResponse).id}`).expect(204);

    const promoted = await send(token, 'patch', `/users/${userIds.CIRCUIT_ASSISTANT}`, {
      role: UserRole.CIRCUIT_COORDINATOR,
    }).expect(200);
    expect(promoted.body).toMatchObject({ role: UserRole.CIRCUIT_COORDINATOR });
  });

  it.each(ALL_ROLES)('não deixa %s alterar o próprio papel', async (role) => {
    const { congregationId, userIds } = await seed();
    const token = await tokenOf(role);
    const before = await snapshot();

    for (const newRole of ALL_ROLES.filter((candidate) => candidate !== role)) {
      await send(token, 'patch', `/users/${userIds[role]}`, { role: newRole, congregationId }).expect(403);
      await send(token, 'patch', '/users/me', { role: newRole }).expect(400);
    }
    await send(token, 'patch', '/users/me', { isActive: false }).expect(400);
    await send(token, 'patch', '/users/me', { congregationId }).expect(400);

    expect(await snapshot()).toEqual(before);
  });

  it.each(CIRCUIT_ROLES)('não deixa %s trocar a própria senha nem desativar a própria conta', async (role) => {
    const { userIds } = await seed();
    const token = await tokenOf(role);
    const path = `/users/${userIds[role]}`;
    const before = await snapshot();

    await send(token, 'patch', path, { name: 'Outro', password: 'OutraSenha@123' }).expect(403);
    await send(token, 'delete', path).expect(403);
    expect(await snapshot()).toEqual(before);

    await send(token, 'patch', path, { name: 'Meu Nome' }).expect(200);
  });

  it.each(CIRCUIT_ROLES)('responde 403 a %s sobre usuário e circuito de outro circuito', async (role) => {
    const { congregationId, foreignCircuitId, foreignUserId } = await seed();
    const token = await tokenOf(role);
    const before = await snapshot();
    const body = newUser(UserRole.CONGREGATION_ASSISTANT, congregationId);

    await send(token, 'post', `/circuits/${foreignCircuitId}/users`, body).expect(403);
    await send(token, 'get', `/circuits/${foreignCircuitId}/users`).expect(403);
    await send(token, 'patch', `/circuits/${foreignCircuitId}`, { name: 'Outro nome' }).expect(403);
    await send(token, 'get', `/users/${foreignUserId}`).expect(403);
    await send(token, 'patch', `/users/${foreignUserId}`, { name: 'Outro' }).expect(403);
    await send(token, 'delete', `/users/${foreignUserId}`).expect(403);

    expect(await snapshot()).toEqual(before);
  });

  it.each(ALL_ROLES)('mantém GET e PATCH /users/me para %s', async (role) => {
    const { userIds } = await seed();
    const token = await tokenOf(role);

    const me = await send(token, 'get', '/users/me').expect(200);
    expect(me.body).toMatchObject({ id: userIds[role], role });

    const updated = await send(token, 'patch', '/users/me', { name: 'Meu Nome', phone: '19998887766' }).expect(200);
    expect(updated.body).toMatchObject({ id: userIds[role], role, name: 'Meu Nome', phone: '19998887766' });
  });

  it.each(ALL_ROLES)('responde 404 a %s em DELETE /circuits/:id, e o circuito continua lá', async (role) => {
    const { circuitId } = await seed();
    const token = await tokenOf(role);
    const before = await snapshot();

    await send(token, 'delete', `/circuits/${circuitId}`).expect(404);

    expect(await snapshot()).toEqual(before);
  });

  it('leva o papel novo aos vínculos ao passar entre congregação e circuito', async () => {
    const { congregationId, otherCongregationId, userIds } = await seed();
    const token = await tokenOf(UserRole.CIRCUIT_COORDINATOR);
    const userId = userIds.CONGREGATION_ASSISTANT;
    await ctx.prisma.userCongregation.create({
      data: { userId, congregationId: otherCongregationId, role: UserRole.CONGREGATION_ASSISTANT },
    });
    const linkRoles = async (): Promise<Record<string, UserRole>> => {
      const links = await ctx.prisma.userCongregation.findMany({ where: { userId } });
      return Object.fromEntries(links.map((link) => [link.congregationId, link.role]));
    };

    await send(token, 'patch', `/users/${userId}`, { role: UserRole.CIRCUIT_ASSISTANT }).expect(200);
    expect(await linkRoles()).toEqual({
      [congregationId]: UserRole.CIRCUIT_ASSISTANT,
      [otherCongregationId]: UserRole.CIRCUIT_ASSISTANT,
    });

    // Volta para a congregação, trocando também a principal: sobra só o vínculo dela, com o papel novo.
    await send(token, 'patch', `/users/${userId}`, {
      role: UserRole.CONGREGATION_COORDINATOR,
      congregationId: otherCongregationId,
    }).expect(200);
    expect(await linkRoles()).toEqual({ [otherCongregationId]: UserRole.CONGREGATION_COORDINATOR });
  });

  it('exige congregação ao dar papel de congregação a uma conta de circuito', async () => {
    const { congregationId, userIds } = await seed();
    const token = await tokenOf(UserRole.CIRCUIT_COORDINATOR);
    const path = `/users/${userIds.CIRCUIT_ASSISTANT}`;
    const before = await snapshot();

    await send(token, 'patch', path, { role: UserRole.CONGREGATION_ASSISTANT }).expect(422);
    expect(await snapshot()).toEqual(before);

    await send(token, 'patch', path, { role: UserRole.CONGREGATION_ASSISTANT, congregationId }).expect(200);
    expect(await ctx.prisma.userCongregation.findMany({ where: { userId: userIds.CIRCUIT_ASSISTANT } })).toMatchObject([
      { congregationId, role: UserRole.CONGREGATION_ASSISTANT },
    ]);
  });

  it('responde 404, 409 e 422 ao alterar ou criar conta com dados que não servem', async () => {
    const { circuitId, congregationId, foreignCircuitId, userIds } = await seed();
    const foreignCongregation = await ctx.prisma.congregation.create({
      data: { code: '2001', name: 'Taquaral', circuitId: foreignCircuitId },
    });
    const token = await tokenOf(UserRole.CIRCUIT_COORDINATOR);
    const before = await snapshot();
    const missingId = '99999999-9999-4999-8999-999999999999';
    const usersPath = `/circuits/${circuitId}/users`;
    const targetPath = `/users/${userIds.CONGREGATION_ASSISTANT}`;
    const body = newUser(UserRole.CONGREGATION_ASSISTANT, congregationId);
    const takenEmail = emailOf(UserRole.CIRCUIT_ASSISTANT);

    await send(token, 'patch', `/users/${missingId}`, { name: 'Outro' }).expect(404);
    await send(token, 'delete', `/users/${missingId}`).expect(404);
    await send(token, 'post', usersPath, { ...body, congregationId: missingId }).expect(404);
    await send(token, 'post', usersPath, { ...body, email: takenEmail }).expect(409);
    await send(token, 'patch', targetPath, { email: takenEmail }).expect(409);
    await send(token, 'post', usersPath, { ...body, congregationId: foreignCongregation.id }).expect(422);
    await send(token, 'patch', targetPath, { congregationId: foreignCongregation.id }).expect(422);

    expect(await snapshot()).toEqual(before);
  });

  it('confere o papel que o alvo tem na hora da escrita, e não o de antes da espera', async () => {
    const { userIds } = await seed();
    const token = await tokenOf(UserRole.CIRCUIT_ASSISTANT);
    const targetId = userIds.CONGREGATION_COORDINATOR;

    // A promoção fica aberta enquanto as duas requisições esperam a trava da conta.
    const [updateStatus, removeStatus] = await ctx.prisma.$transaction(
      async (tx) => {
        await tx.user.update({ where: { id: targetId }, data: { role: UserRole.CIRCUIT_COORDINATOR } });
        const responses = [
          send(token, 'patch', `/users/${targetId}`, { name: 'Outro' }).then(({ status }) => status),
          send(token, 'delete', `/users/${targetId}`).then(({ status }) => status),
        ];
        await waitForBlockedConnections(ctx.prisma, responses.length);
        return responses;
      },
      { timeout: 10_000 },
    );

    expect([await updateStatus, await removeStatus]).toEqual([403, 403]);
    expect(await ctx.prisma.user.findUniqueOrThrow({ where: { id: targetId } })).toMatchObject({
      name: 'Usuário de Teste',
      isActive: true,
      role: UserRole.CIRCUIT_COORDINATOR,
    });
  });

  it.each([
    ['o nome', (round: number, side: string): object => ({ name: `Conta ${side} ${round}` })],
    ['o e-mail', (round: number, side: string): object => ({ email: `conta-${side}-${round}@suoac.test` })],
  ])('atende duas contas do circuito que alteram %s uma da outra ao mesmo tempo', async (_field, buildBody) => {
    const { userIds } = await seed();
    const secondEmail = 'segundo-circuito@suoac.test';
    const { circuitId } = await ctx.prisma.user.findUniqueOrThrow({ where: { id: userIds.CIRCUIT_COORDINATOR } });
    const second = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId,
      email: secondEmail,
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });
    const firstToken = await tokenOf(UserRole.CIRCUIT_COORDINATOR);
    const secondToken = (await loginAs(ctx.app, secondEmail, PASSWORD)).accessToken;
    const statuses: number[] = [];

    // Um par por vez: a disputa é entre as duas contas, e várias rodadas a tornam certa.
    for (const round of Array.from({ length: 15 }).keys()) {
      const pair = await Promise.all([
        send(firstToken, 'patch', `/users/${second.id}`, buildBody(round, 'b')),
        send(secondToken, 'patch', `/users/${userIds.CIRCUIT_COORDINATOR}`, buildBody(round, 'a')),
      ]);
      statuses.push(...pair.map(({ status }) => status));
    }

    expect(statuses).toEqual(statuses.map(() => 200));
    expect(await ctx.prisma.auditLog.count({ where: { entity: 'User', action: 'UPDATE' } })).toBe(statuses.length);
  });
});
