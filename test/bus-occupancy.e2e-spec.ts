import request from 'supertest';
import type { BusPassengersResponse } from '../src/buses/interfaces/bus-passengers-response.interface';
import type { EventOccupancyResponse } from '../src/buses/interfaces/event-occupancy-response.interface';
import { EncryptionService } from '../src/common/encryption/encryption.service';
import { EventStatus, EventType, UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables, waitForBlockedConnections } from './support/database';

const PASSWORD = 'SenhaForte@123';

describe('Ocupação dos ônibus (e2e)', () => {
  let ctx: TestAppContext;
  let eventId: string;
  let dayIds: [string, string];
  let congregationId: string;
  let coordinatorId: string;
  let token: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await truncateAllTables(ctx.prisma);

    const circuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito SP-17', city: 'São Paulo', state: 'SP' },
    });
    const congregation = await ctx.prisma.congregation.create({
      data: { name: 'Central', code: 'C-1', circuitId: circuit.id },
    });
    congregationId = congregation.id;
    const coordinator = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      email: 'circuit@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });
    coordinatorId = coordinator.id;
    const event = await ctx.prisma.event.create({
      data: {
        title: 'Congresso Regional',
        type: EventType.REGIONAL_CONVENTION,
        ticketPrice: 40,
        status: EventStatus.OPEN,
        registrationDeadline: new Date('2027-06-01T00:00:00Z'),
        paymentDeadline: new Date('2027-06-10T00:00:00Z'),
        venue: 'Salão de Assembleias',
        circuitId: circuit.id,
        createdById: coordinator.id,
        eventDays: {
          create: [1, 2].map((dayNumber) => ({
            dayNumber,
            date: new Date(`2027-07-0${dayNumber}T00:00:00Z`),
            label: `Dia ${dayNumber}`,
            departureTime: '06:30',
            returnTime: '18:00',
          })),
        },
      },
      include: { eventDays: { orderBy: { dayNumber: 'asc' } } },
    });

    eventId = event.id;
    dayIds = event.eventDays.map((day) => day.id) as [string, string];
    token = (await loginAs(ctx.app, 'circuit@suoac.test', PASSWORD)).accessToken;
  });

  afterAll(async () => {
    await ctx.close();
  });

  function call(method: 'get' | 'post' | 'patch', path: string, body?: object): request.Test {
    return request(ctx.app.getHttpServer())[method](path).set('Authorization', `Bearer ${token}`).send(body);
  }

  async function enroll(name: string, rg: string, selectedDayIds: string[]): Promise<string> {
    const response = await call('post', `/events/${eventId}/passengers`, {
      name,
      rg,
      congregationId,
      dayIds: selectedDayIds,
    }).expect(201);

    return (response.body as { id: string }).id;
  }

  async function getOccupancy(): Promise<EventOccupancyResponse> {
    return (await call('get', `/events/${eventId}/occupancy`).expect(200)).body as EventOccupancyResponse;
  }

  it('deve fechar as contagens de cada dia com ônibus cheio, passageiro sem poltrona e dia sem ônibus', async () => {
    const [first, second] = dayIds;
    // Ônibus pequeno, direto no banco: a API só cria de 46 lugares.
    const bus = await ctx.prisma.bus.create({ data: { eventDayId: first, capacity: 2, number: 1 } });
    await enroll('Ana', '100000001', [first, second]);
    await enroll('Bia', '100000002', [first]);
    await enroll('Caio', '100000003', [first]);

    const { days } = await getOccupancy();

    expect(days).toEqual([
      {
        eventDayId: first,
        date: '2027-07-01T00:00:00.000Z',
        label: 'Dia 1',
        status: 'ACTIVE',
        departureTime: '06:30',
        returnTime: '18:00',
        passengers: 3,
        capacity: 2,
        occupied: 2,
        free: 0,
        withoutSeat: 1,
        buses: [{ id: bus.id, number: 1, label: null, capacity: 2, occupiedSeats: [1, 2] }],
      },
      expect.objectContaining({
        eventDayId: second,
        passengers: 1,
        capacity: 0,
        occupied: 0,
        free: 0,
        withoutSeat: 1,
        buses: [],
      }),
    ]);
  });

  it('deve mostrar o dia cancelado com o status e as poltronas liberadas', async () => {
    const [first, second] = dayIds;
    await ctx.prisma.bus.create({ data: { eventDayId: second, number: 1 } });
    await enroll('Ana', '100000001', [first, second]);
    await call('patch', `/event-days/${second}/cancel`).expect(200);

    const { days } = await getOccupancy();

    expect(days[1]).toMatchObject({ status: 'CANCELLED', passengers: 1, occupied: 0, free: 46, withoutSeat: 1 });
  });

  it('deve listar só os passageiros do ônibus, por poltrona, com o RG e todos os dias da inscrição', async () => {
    const [first, second] = dayIds;
    const [firstBus] = await Promise.all(
      dayIds.map((eventDayId) => ctx.prisma.bus.create({ data: { eventDayId, number: 1 } })),
    );
    const zilda = await enroll('Zilda', '100000001', [second, first]);
    const ana = await enroll('Ana', '100000002', [first]);
    await enroll('Só no segundo dia', '100000003', [second]);

    const body = (await call('get', `/buses/${firstBus!.id}/passengers`).expect(200)).body as BusPassengersResponse;

    expect(body).toEqual({
      bus: { id: firstBus!.id, number: 1, label: null, capacity: 46 },
      day: {
        eventDayId: first,
        date: '2027-07-01T00:00:00.000Z',
        label: 'Dia 1',
        departureTime: '06:30',
        returnTime: '18:00',
      },
      passengers: [
        {
          eventPassengerId: zilda,
          seatNumber: 1,
          name: 'Zilda',
          rg: '100000001',
          congregation: { id: congregationId, name: 'Central' },
          paymentStatus: 'PENDING',
          eventDayIds: [first, second],
        },
        expect.objectContaining({ eventPassengerId: ana, seatNumber: 2, eventDayIds: [first] }),
      ],
    });
  });

  it('deve ordenar ônibus, poltronas e dias pelo número, e não pela ordem em que foram gravados', async () => {
    const [first, second] = dayIds;
    const lastBus = await ctx.prisma.bus.create({ data: { eventDayId: first, number: 2 } });
    const firstBus = await ctx.prisma.bus.create({ data: { eventDayId: first, number: 1 } });
    // Direto no banco: a API entrega as poltronas já em ordem.
    for (const seatNumber of [3, 1, 2]) {
      const passenger = await ctx.prisma.passenger.create({
        data: {
          name: `Poltrona ${seatNumber}`,
          rgEncrypted: ctx.app.get(EncryptionService).encrypt(`10000000${seatNumber}`),
          rgHash: `hash-${seatNumber}`,
          congregationId,
        },
      });
      const { id: eventPassengerId } = await ctx.prisma.eventPassenger.create({
        data: { totalAmount: 80, eventId, passengerId: passenger.id, congregationId, registeredById: coordinatorId },
      });
      await ctx.prisma.eventPassengerDay.create({ data: { eventPassengerId, eventDayId: second } });
      await ctx.prisma.eventPassengerDay.create({
        data: { eventPassengerId, eventDayId: first, busId: firstBus.id, seatNumber },
      });
    }

    const { days } = await getOccupancy();
    const { passengers } = (await call('get', `/buses/${firstBus.id}/passengers`).expect(200))
      .body as BusPassengersResponse;

    expect(days[0]?.buses.map(({ id }) => id)).toEqual([firstBus.id, lastBus.id]);
    expect(passengers.map(({ seatNumber, rg, eventDayIds }) => ({ seatNumber, rg, eventDayIds }))).toEqual(
      [1, 2, 3].map((seatNumber) => ({ seatNumber, rg: `10000000${seatNumber}`, eventDayIds: [first, second] })),
    );
  });

  it('deve listar os passageiros mesmo quando uma inscrição é removida no meio da leitura', async () => {
    const [first] = dayIds;
    const bus = await ctx.prisma.bus.create({ data: { eventDayId: first, number: 1 } });
    await enroll('Ana', '100000001', [first]);
    const removedId = await enroll('Bia', '100000002', [first]);

    // Segura a leitura depois das poltronas e antes das inscrições, e remove uma delas nesse intervalo.
    const { response } = await ctx.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE event_passengers IN ACCESS EXCLUSIVE MODE`;
        const response = call('get', `/buses/${bus.id}/passengers`).then(({ status, body }) => ({ status, body }));
        await waitForBlockedConnections(ctx.prisma, 1);
        await tx.eventPassenger.delete({ where: { id: removedId } });

        return { response };
      },
      { timeout: 10000 },
    );
    const { status, body } = await response;

    expect(status).toBe(200);
    expect((body as BusPassengersResponse).passengers.map(({ name }) => name)).toEqual(['Ana', 'Bia']);
  });

  it('deve listar quem está sem poltrona no dia, por ordem de inscrição e em páginas', async () => {
    const [first, second] = dayIds;
    await ctx.prisma.bus.create({ data: { eventDayId: first, number: 1, capacity: 1 } });
    await enroll('Com poltrona', '100000001', [first]);
    const newest = await enroll('Ana', '100000002', [first]);
    const oldest = await enroll('Zilda', '100000003', [first]);
    await enroll('Só no segundo dia', '100000004', [second]);
    // Inverte a ordem de gravação: a lista segue a data da inscrição, e não o nome nem o banco.
    await ctx.prisma.eventPassenger.update({
      where: { id: oldest },
      data: { createdAt: new Date('2026-01-01T10:00:00Z') },
    });
    const path = `/events/${eventId}/days/${first}/passengers-without-seat`;

    const firstPage = await call('get', `${path}?limit=1`).expect(200);
    const secondPage = await call('get', `${path}?limit=1&page=2`).expect(200);

    expect(firstPage.body).toEqual({
      data: [
        {
          eventPassengerId: oldest,
          name: 'Zilda',
          congregation: { id: congregationId, name: 'Central' },
          registeredAt: '2026-01-01T10:00:00.000Z',
        },
      ],
      meta: { total: 2, page: 1, limit: 1, totalPages: 2 },
    });
    expect(secondPage.body).toMatchObject({ data: [{ eventPassengerId: newest }], meta: { total: 2, page: 2 } });
  });

  it('deve responder lista vazia no dia cancelado, mesmo com inscritos', async () => {
    const [first, second] = dayIds;
    await enroll('Ana', '100000001', [first, second]);
    const path = `/events/${eventId}/days/${second}/passengers-without-seat`;
    const before = await call('get', path).expect(200);
    await call('patch', `/event-days/${second}/cancel`).expect(200);

    const after = await call('get', path).expect(200);

    expect(before.body).toMatchObject({ meta: { total: 1 } });
    expect(after.body).toEqual({ data: [], meta: { total: 0, page: 1, limit: 20, totalPages: 0 } });
  });
});
