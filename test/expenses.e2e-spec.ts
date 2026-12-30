import request from 'supertest';
import type { EventExpensesResponse, ExpenseResponse } from '../src/expenses/interfaces/expense-response.interface';
import { EventStatus, EventType, ExpenseCategory, UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const PASSWORD = 'SenhaForte@123';
const HOUR_MS = 60 * 60 * 1000;

interface Scenario {
  eventId: string;
  draftEventId: string;
  coordinatorId: string;
  coordinatorToken: string;
  assistantToken: string;
  congregationToken: string;
  otherCircuitToken: string;
}

describe('Despesas do evento (e2e)', () => {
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
    const otherCircuit = await ctx.prisma.circuit.create({ data: { name: 'SP-18', city: 'Campinas', state: 'SP' } });
    const congregation = await ctx.prisma.congregation.create({
      data: { code: '1001', name: 'Vila Mariana', circuitId: circuit.id },
    });

    const account = { circuitId: circuit.id, password: PASSWORD };
    const coordinator = await createTestUser(ctx.prisma, ctx.hashing, {
      ...account,
      email: 'coordenador@suoac.test',
      role: UserRole.CIRCUIT_COORDINATOR,
    });
    await createTestUser(ctx.prisma, ctx.hashing, {
      ...account,
      email: 'assistente@suoac.test',
      role: UserRole.CIRCUIT_ASSISTANT,
    });
    await createTestUser(ctx.prisma, ctx.hashing, {
      ...account,
      email: 'congregacao@suoac.test',
      role: UserRole.CONGREGATION_COORDINATOR,
      congregationId: congregation.id,
    });
    await createTestUser(ctx.prisma, ctx.hashing, {
      ...account,
      circuitId: otherCircuit.id,
      email: 'outro@suoac.test',
      role: UserRole.CIRCUIT_COORDINATOR,
    });

    const createEvent = (status: EventStatus): Promise<{ id: string }> =>
      ctx.prisma.event.create({
        data: {
          title: `Evento ${status}`,
          type: EventType.ASSEMBLY,
          ticketPrice: 40,
          status,
          registrationDeadline: new Date(Date.now() + 720 * HOUR_MS),
          paymentDeadline: new Date(Date.now() + 720 * HOUR_MS),
          venue: 'Salão de Assembleias',
          circuitId: circuit.id,
          createdById: coordinator.id,
        },
      });
    const event = await createEvent(EventStatus.OPEN);
    const draftEvent = await createEvent(EventStatus.DRAFT);
    const tokenOf = async (email: string): Promise<string> => (await loginAs(ctx.app, email, PASSWORD)).accessToken;

    return {
      eventId: event.id,
      draftEventId: draftEvent.id,
      coordinatorId: coordinator.id,
      coordinatorToken: await tokenOf('coordenador@suoac.test'),
      assistantToken: await tokenOf('assistente@suoac.test'),
      congregationToken: await tokenOf('congregacao@suoac.test'),
      otherCircuitToken: await tokenOf('outro@suoac.test'),
    };
  }

  function send(token: string, method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object): request.Test {
    const pending = request(ctx.app.getHttpServer())[method](path).set('Authorization', `Bearer ${token}`);
    return body ? pending.send(body) : pending;
  }

  function buildExpense(overrides: object = {}): object {
    return {
      description: 'Aluguel dos ônibus',
      amount: 1500.5,
      category: ExpenseCategory.BUS_PAYMENT,
      incurredAt: new Date(Date.now() - HOUR_MS).toISOString(),
      ...overrides,
    };
  }

  it.each(['congregationToken', 'otherCircuitToken'] as const)(
    'responde 403 a quem não é do circuito do evento, e nada muda no banco: %s',
    async (caller) => {
      const { eventId, coordinatorToken, ...scenario } = await seed();
      const token = scenario[caller];
      const created = await send(coordinatorToken, 'post', `/events/${eventId}/expenses`, buildExpense()).expect(201);
      const { id } = created.body as ExpenseResponse;
      const before = await ctx.prisma.expense.findMany();

      await send(token, 'post', `/events/${eventId}/expenses`, buildExpense()).expect(403);
      await send(token, 'get', `/events/${eventId}/expenses`).expect(403);
      await send(token, 'get', `/expenses/${id}`).expect(403);
      await send(token, 'patch', `/expenses/${id}`, { amount: 1 }).expect(403);
      await send(token, 'delete', `/expenses/${id}`).expect(403);

      expect(await ctx.prisma.expense.findMany()).toEqual(before);
    },
  );

  it('registra, altera e remove a despesa, com auditoria e sem apagar a linha', async () => {
    const { eventId, coordinatorId, coordinatorToken, assistantToken } = await seed();

    const created = await send(coordinatorToken, 'post', `/events/${eventId}/expenses`, buildExpense()).expect(201);
    const { id } = created.body as ExpenseResponse;
    expect(created.body).toMatchObject({
      eventId,
      description: 'Aluguel dos ônibus',
      amount: '1500.50',
      category: ExpenseCategory.BUS_PAYMENT,
      registeredById: coordinatorId,
    });

    const updated = await send(assistantToken, 'patch', `/expenses/${id}`, { amount: 1600 }).expect(200);
    expect(updated.body).toMatchObject({ id, amount: '1600.00', description: 'Aluguel dos ônibus' });

    await send(assistantToken, 'delete', `/expenses/${id}`).expect(204);
    await send(coordinatorToken, 'get', `/expenses/${id}`).expect(404);
    await send(coordinatorToken, 'delete', `/expenses/${id}`).expect(404);

    const stored = await ctx.prisma.expense.findUniqueOrThrow({ where: { id } });
    expect(stored.deletedAt).not.toBeNull();
    const logs = await ctx.prisma.auditLog.findMany({
      where: { entity: 'Expense', entityId: id },
      orderBy: { createdAt: 'asc' },
    });
    expect(logs.map(({ action }) => action)).toEqual(['CREATE', 'UPDATE', 'DELETE']);
  });

  it('lista com filtro por categoria e total do recorte, sem as removidas', async () => {
    const { eventId, coordinatorToken } = await seed();
    const path = `/events/${eventId}/expenses`;
    const other = { description: 'Lanche', amount: 99.5, category: ExpenseCategory.OTHER };
    await send(coordinatorToken, 'post', path, buildExpense({ amount: 1000 })).expect(201);
    await send(coordinatorToken, 'post', path, buildExpense(other)).expect(201);
    const removed = await send(coordinatorToken, 'post', path, buildExpense({ amount: 500 })).expect(201);
    await send(coordinatorToken, 'delete', `/expenses/${(removed.body as ExpenseResponse).id}`).expect(204);

    const all = (await send(coordinatorToken, 'get', path).expect(200)).body as EventExpensesResponse;
    expect(all.meta).toMatchObject({ total: 2, totalExpenses: '1099.50' });

    const filtered = await send(coordinatorToken, 'get', `${path}?category=OTHER`).expect(200);
    const { data, meta } = filtered.body as EventExpensesResponse;
    expect(data.map(({ description }) => description)).toEqual(['Lanche']);
    expect(meta).toMatchObject({ total: 1, totalExpenses: '99.50' });
  });

  it('recusa com 422 data futura e evento em rascunho, e com 400 valor inválido', async () => {
    const { eventId, draftEventId, coordinatorToken } = await seed();
    const tomorrow = new Date(Date.now() + 24 * HOUR_MS).toISOString();
    const path = `/events/${eventId}/expenses`;

    await send(coordinatorToken, 'post', path, buildExpense({ incurredAt: tomorrow })).expect(422);
    await send(coordinatorToken, 'post', `/events/${draftEventId}/expenses`, buildExpense()).expect(422);
    await send(coordinatorToken, 'post', path, buildExpense({ amount: 0 })).expect(400);

    expect(await ctx.prisma.expense.count()).toBe(0);
  });
});
