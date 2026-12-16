import request from 'supertest';
import { EventStatus, EventType, UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const PASSWORD = 'SenhaForte@123';

describe('Isolamento multi-tenant por circuito (e2e)', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await truncateAllTables(ctx.prisma);
    ctx.emails.clear();
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function seedTwoCircuits(): Promise<{
    circuitAId: string;
    circuitBId: string;
    eventAId: string;
    eventBId: string;
    passengerBId: string;
    eventPassengerBId: string;
    tokenA: string;
  }> {
    const [circuitA, circuitB] = await Promise.all([
      ctx.prisma.circuit.create({ data: { name: 'Circuito A', city: 'São Paulo', state: 'SP' } }),
      ctx.prisma.circuit.create({ data: { name: 'Circuito B', city: 'Campinas', state: 'SP' } }),
    ]);

    const [congA, congB] = await Promise.all([
      ctx.prisma.congregation.create({ data: { code: 'CONG-A', name: 'Congregação A', circuitId: circuitA.id } }),
      ctx.prisma.congregation.create({ data: { code: 'CONG-B', name: 'Congregação B', circuitId: circuitB.id } }),
    ]);

    const userA = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuitA.id,
      email: 'coord-a@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });
    const userB = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuitB.id,
      email: 'coord-b@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });

    const futureDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    const [eventA, eventB] = await Promise.all([
      ctx.prisma.event.create({
        data: {
          title: 'Assembleia Circuito A',
          type: EventType.ASSEMBLY,
          ticketPrice: 40,
          status: EventStatus.OPEN,
          registrationDeadline: futureDate,
          paymentDeadline: futureDate,
          venue: 'Salão A',
          circuitId: circuitA.id,
          createdById: userA.id,
        },
      }),
      ctx.prisma.event.create({
        data: {
          title: 'Assembleia Circuito B',
          type: EventType.ASSEMBLY,
          ticketPrice: 50,
          status: EventStatus.OPEN,
          registrationDeadline: futureDate,
          paymentDeadline: futureDate,
          venue: 'Salão B',
          circuitId: circuitB.id,
          createdById: userB.id,
        },
      }),
    ]);

    const passengerB = await ctx.prisma.passenger.create({
      data: {
        name: 'Passageiro do Circuito B',
        rgEncrypted: 'encrypted-rg-b',
        rgHash: 'b'.repeat(64),
        congregationId: congB.id,
      },
    });

    const eventPassengerB = await ctx.prisma.eventPassenger.create({
      data: {
        totalAmount: 50,
        eventId: eventB.id,
        passengerId: passengerB.id,
        congregationId: congB.id,
        registeredById: userB.id,
      },
    });

    // Mantém congA referenciada para cobrir o cenário de dois circuitos completos.
    expect(congA.circuitId).toBe(circuitA.id);

    const authA = await loginAs(ctx.app, 'coord-a@suoac.test', PASSWORD);

    return {
      circuitAId: circuitA.id,
      circuitBId: circuitB.id,
      eventAId: eventA.id,
      eventBId: eventB.id,
      passengerBId: passengerB.id,
      eventPassengerBId: eventPassengerB.id,
      tokenA: authA.accessToken,
    };
  }

  it('deve impedir acesso do Circuito A a rotas com :circuitId e recursos diretos do Circuito B', async () => {
    const { circuitAId, circuitBId, eventAId, eventBId, passengerBId, eventPassengerBId, tokenA } =
      await seedTwoCircuits();

    // Rota com :circuitId (CircuitOwnershipGuard)
    await request(ctx.app.getHttpServer())
      .get(`/circuits/${circuitBId}/events`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(403);

    // Rotas diretas por ID (checkCircuitOwnership nos services)
    await request(ctx.app.getHttpServer())
      .get(`/events/${eventBId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(403);

    await request(ctx.app.getHttpServer())
      .patch(`/events/${eventBId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ title: 'Tentativa de invasão' })
      .expect(403);

    await request(ctx.app.getHttpServer())
      .get(`/passengers/${passengerBId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(403);

    await request(ctx.app.getHttpServer())
      .post(`/event-passengers/${eventPassengerBId}/payments`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ amount: 10, paidAt: new Date(Date.now() - 60_000).toISOString() })
      .expect(403);

    // Listagem do próprio circuito retorna apenas o evento do Circuito A
    const ownEvents = await request(ctx.app.getHttpServer())
      .get(`/circuits/${circuitAId}/events`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);

    const ids = (ownEvents.body as { data: Array<{ id: string }> }).data.map((event) => event.id);
    expect(ids).toEqual([eventAId]);
  });
});
