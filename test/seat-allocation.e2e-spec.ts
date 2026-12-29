import request from 'supertest';
import type { EventPassengerDayResponse } from '../src/event-passengers/interfaces/event-passenger-response.interface';
import { EventRetentionService } from '../src/events/event-retention.service';
import { EventStatus, EventType, UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables, waitForBlockedConnections } from './support/database';

const PASSWORD = 'SenhaForte@123';

interface EnrollmentBody {
  id: string;
  paidAmount: string;
  days: EventPassengerDayResponse[];
}

describe('Alocação de poltronas (e2e)', () => {
  let ctx: TestAppContext;
  let eventId: string;
  let dayIds: [string, string, string];
  let userId: string;
  let congregationIds: { alfa: string; beta: string };
  let token: string;
  let nextRg = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await truncateAllTables(ctx.prisma);

    const circuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito SP-17', city: 'São Paulo', state: 'SP' },
    });
    const [beta, alfa] = await Promise.all(
      ['Beta', 'alfa'].map((name, index) =>
        ctx.prisma.congregation.create({ data: { name, code: `C-${index}`, circuitId: circuit.id } }),
      ),
    );
    congregationIds = { alfa: alfa!.id, beta: beta!.id };

    const coordinator = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      email: 'circuit@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });
    userId = coordinator.id;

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
          create: [1, 2, 3].map((dayNumber) => ({
            dayNumber,
            date: new Date(`2027-07-0${dayNumber}T00:00:00Z`),
            label: `Dia ${dayNumber}`,
            departureTime: '06:00',
            returnTime: '18:00',
          })),
        },
      },
      include: { eventDays: { orderBy: { dayNumber: 'asc' } } },
    });

    eventId = event.id;
    dayIds = event.eventDays.map((day) => day.id) as [string, string, string];
    token = (await loginAs(ctx.app, 'circuit@suoac.test', PASSWORD)).accessToken;
  });

  afterAll(async () => {
    await ctx.close();
  });

  function call(method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object): request.Test {
    return request(ctx.app.getHttpServer())[method](path).set('Authorization', `Bearer ${token}`).send(body);
  }

  function enroll(selectedDayIds: string[], congregationId = congregationIds.alfa, payment?: object): request.Test {
    nextRg += 1;

    return call('post', `/events/${eventId}/passengers`, {
      name: `Passageiro ${nextRg}`,
      rg: String(100000000 + nextRg),
      congregationId,
      dayIds: selectedDayIds,
      ...(payment && { payment }),
    });
  }

  async function enrolled(selectedDayIds: string[], congregationId?: string): Promise<EnrollmentBody> {
    return (await enroll(selectedDayIds, congregationId).expect(201)).body as EnrollmentBody;
  }

  /** Ônibus pequeno, direto no banco: a API só cria de 46 lugares. */
  async function createBus(eventDayId: string, capacity: number, number = 1): Promise<string> {
    return (await ctx.prisma.bus.create({ data: { eventDayId, capacity, number } })).id;
  }

  /** Poltrona da inscrição no dia, no formato "ônibus-poltrona". */
  async function seatOf(enrollment: EnrollmentBody, dayId: string): Promise<string | null> {
    const body = (await call('get', `/event-passengers/${enrollment.id}`).expect(200)).body as EnrollmentBody;
    const seat = body.days.find((day) => day.eventDayId === dayId)?.seat;

    return seat ? `${seat.busNumber}-${seat.seatNumber}` : null;
  }

  it('deve entregar a primeira poltrona livre, por ônibus e número, e aceitar quem não couber', async () => {
    const [day] = dayIds;
    const secondBusId = await createBus(day, 1, 2);
    const firstBusId = await createBus(day, 2, 1);

    const seats = [await enrolled([day]), await enrolled([day]), await enrolled([day]), await enrolled([day])].map(
      ({ days }) => days[0]?.seat,
    );

    expect(seats).toEqual([
      { busId: firstBusId, busNumber: 1, seatNumber: 1 },
      { busId: firstBusId, busNumber: 1, seatNumber: 2 },
      { busId: secondBusId, busNumber: 2, seatNumber: 1 },
      null,
    ]);
  });

  it('deve inscrever com pagamento e poltrona, e devolver a poltrona na listagem', async () => {
    const [day] = dayIds;
    const busId = await createBus(day, 1);
    const response = await enroll([day], congregationIds.alfa, { amount: 40, paidAt: '2026-01-01' }).expect(201);

    expect(response.body).toMatchObject({ paidAmount: '40.00', paymentStatus: 'PAID' });
    const list = await call('get', `/events/${eventId}/passengers`).expect(200);
    expect((list.body as { data: EnrollmentBody[] }).data[0]?.days[0]?.seat).toEqual({
      busId,
      busNumber: 1,
      seatNumber: 1,
    });
  });

  it('deve alocar só uma das inscrições simultâneas que disputam a última poltrona', async () => {
    const [day] = dayIds;
    await createBus(day, 1);

    // Segura o dia até todas chegarem à trava dele: garante que a disputa acontece de verdade.
    const { responses } = await ctx.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM event_days WHERE id = ${day}::uuid FOR UPDATE`;
        const requests = [1, 2, 3, 4].map(() => enroll([day]).then(({ status, body }) => ({ status, body })));
        await waitForBlockedConnections(ctx.prisma, 4);

        return { responses: Promise.all(requests) };
      },
      { timeout: 10000 },
    );
    const results = await responses;

    expect(results.map(({ status }) => status)).toEqual([201, 201, 201, 201]);
    expect(results.filter(({ body }) => (body as EnrollmentBody).days[0]?.seat !== null)).toHaveLength(1);
    await expect(ctx.prisma.eventPassengerDay.count({ where: { eventDayId: day } })).resolves.toBe(4);
  });

  it('não deve entrar em deadlock com dias em ordem trocada nem com dia novo entrando no evento', async () => {
    const [first, second, third] = dayIds;
    await createBus(first, 2);
    await createBus(second, 2);

    const responses = await Promise.all([
      enroll([first, second, third]).then(({ status }) => status),
      enroll([third, second, first]).then(({ status }) => status),
      call('post', `/events/${eventId}/days`, {
        date: '2027-06-30',
        departureTime: '06:00',
        returnTime: '18:00',
      }).then(({ status }) => status),
      enroll([second, first]).then(({ status }) => status),
    ]);

    expect(responses).toEqual([201, 201, 201, 201]);
  });

  it('deve travar os dias por ordem de id, e não pela ordem em que foram gravados', async () => {
    const [lowestId, highestId] = ['00000000-0000-4000-8000-000000000001', 'ffffffff-ffff-4fff-8fff-ffffffffffff'];
    await ctx.prisma.eventDay.deleteMany({ where: { eventId } });
    // O de maior id é gravado primeiro: sem a ordenação, ele seria travado antes.
    for (const [index, id] of [highestId, lowestId].entries()) {
      await ctx.prisma.eventDay.create({
        data: {
          id,
          eventId,
          dayNumber: index + 1,
          date: new Date(`2027-07-0${index + 1}T00:00:00Z`),
          label: `Dia ${index + 1}`,
          departureTime: '06:00',
          returnTime: '18:00',
        },
      });
    }

    const { response } = await ctx.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM event_days WHERE id = ${lowestId}::uuid FOR UPDATE`;
        const response = enroll([highestId, lowestId]).then(({ status }) => status);
        await waitForBlockedConnections(ctx.prisma, 1);
        // Falha se a inscrição, parada no menor id, já tiver travado o maior.
        await tx.$queryRaw`SELECT id FROM event_days WHERE id = ${highestId}::uuid FOR UPDATE NOWAIT`;

        return { response };
      },
      { timeout: 10000 },
    );

    await expect(response).resolves.toBe(201);
  });

  it('deve recusar a inscrição quando a congregação sai do evento no meio dela', async () => {
    const { response } = await ctx.prisma.$transaction(
      async (tx) => {
        await tx.event.update({
          where: { id: eventId },
          data: {
            allCongregations: false,
            participatingCongregations: { create: { congregationId: congregationIds.alfa } },
          },
        });
        const response = enroll([dayIds[0]], congregationIds.beta).then(({ status }) => status);
        await waitForBlockedConnections(ctx.prisma, 1);

        return { response };
      },
      { timeout: 10000 },
    );

    await expect(response).resolves.toBe(403);
    await expect(ctx.prisma.eventPassenger.count()).resolves.toBe(0);
  });

  it('deve recusar a inscrição quando o evento é cancelado no meio dela', async () => {
    const [day] = dayIds;
    await createBus(day, 1);

    const { response } = await ctx.prisma.$transaction(
      async (tx) => {
        await tx.event.update({ where: { id: eventId }, data: { status: EventStatus.CANCELLED } });
        const response = enroll([day]).then(({ status }) => status);
        await waitForBlockedConnections(ctx.prisma, 1);

        return { response };
      },
      { timeout: 10000 },
    );

    await expect(response).resolves.toBe(422);
    await expect(ctx.prisma.eventPassenger.count()).resolves.toBe(0);
  });

  it('deve alocar os inscritos ao adicionar ônibus, por congregação, sem mover quem já tem poltrona', async () => {
    const [day, otherDay] = dayIds;
    await createBus(day, 1);
    const seated = await enrolled([day], congregationIds.beta);
    const beta1 = await enrolled([day], congregationIds.beta);
    const alfa1 = await enrolled([day, otherDay], congregationIds.alfa);
    const beta2 = await enrolled([day], congregationIds.beta);
    const alfa2 = await enrolled([day], congregationIds.alfa);

    await call('post', `/events/${eventId}/buses`, { eventDayIds: [day], quantity: 1 }).expect(201);

    await expect(Promise.all([seated, alfa1, alfa2, beta1, beta2].map((ep) => seatOf(ep, day)))).resolves.toEqual([
      '1-1',
      '2-1',
      '2-2',
      '2-3',
      '2-4',
    ]);
    await expect(seatOf(alfa1, otherDay)).resolves.toBeNull();
    await expect(
      ctx.prisma.auditLog.count({ where: { entity: 'EventPassengerDay', action: 'UPDATE', userId } }),
    ).resolves.toBe(5);
  });

  it('deve alocar centenas de inscritos num único envio, deixando sem poltrona só quem não cabe', async () => {
    const total = 5 * 46 + 3;
    const passengers = await ctx.prisma.passenger.createManyAndReturn({
      data: Array.from({ length: total }, (_, index) => ({
        name: `Irmão ${index}`,
        rgEncrypted: 'x',
        rgHash: `hash-${index}`,
        congregationId: index % 2 ? congregationIds.alfa : congregationIds.beta,
      })),
    });
    const enrollments = await ctx.prisma.eventPassenger.createManyAndReturn({
      data: passengers.map(({ id, congregationId }) => ({
        eventId,
        passengerId: id,
        congregationId,
        totalAmount: 120,
        registeredById: userId,
      })),
    });
    await ctx.prisma.eventPassengerDay.createMany({
      data: enrollments.flatMap(({ id }) => dayIds.map((eventDayId) => ({ eventPassengerId: id, eventDayId }))),
    });

    await call('post', `/events/${eventId}/buses`, { eventDayIds: dayIds, quantity: 5 }).expect(201);

    await expect(ctx.prisma.eventPassengerDay.count({ where: { busId: { not: null } } })).resolves.toBe(3 * 5 * 46);
    await expect(ctx.prisma.eventPassengerDay.count({ where: { busId: null } })).resolves.toBe(3 * 3);
  });

  it('deve manter poltrona e check-in dos dias mantidos e passar a vaga do dia removido adiante', async () => {
    const [first, second, third] = dayIds;
    await Promise.all(dayIds.map((dayId) => createBus(dayId, 1)));
    const holder = await enrolled([first, second]);
    const oldest = await enrolled([second]);
    const newest = await enrolled([second]);
    const kept = { eventPassengerId_eventDayId: { eventPassengerId: holder.id, eventDayId: first } };
    const before = await ctx.prisma.eventPassengerDay.update({ where: kept, data: { checkedIn: true } });

    await call('patch', `/event-passengers/${holder.id}/days`, { dayIds: [first, third] }).expect(200);

    await expect(ctx.prisma.eventPassengerDay.findUniqueOrThrow({ where: kept })).resolves.toEqual(before);
    await expect(seatOf(holder, third)).resolves.toBe('1-1');
    await expect(seatOf(oldest, second)).resolves.toBe('1-1');
    await expect(seatOf(newest, second)).resolves.toBeNull();
  });

  it('deve calcular a diferença certa quando a mesma inscrição é editada duas vezes ao mesmo tempo', async () => {
    const [first, second, third] = dayIds;
    const holder = await enrolled([first]);

    const responses = await Promise.all([
      call('patch', `/event-passengers/${holder.id}/days`, { dayIds: [second, third] }).then(({ status }) => status),
      call('patch', `/event-passengers/${holder.id}/days`, { dayIds: [second, third] }).then(({ status }) => status),
    ]);

    expect(responses).toEqual([200, 200]);
    await expect(ctx.prisma.eventPassengerDay.count({ where: { eventPassengerId: holder.id } })).resolves.toBe(2);
  });

  it('deve responder 400 quando os dias se repetem na edição', async () => {
    const [first, second] = dayIds;
    const holder = await enrolled([first]);

    const response = await call('patch', `/event-passengers/${holder.id}/days`, { dayIds: [second, second] });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ fields: [{ field: 'dayIds' }] });
  });

  it('deve passar as vagas de quem sai para quem espera há mais tempo', async () => {
    const [first, second] = dayIds;
    await createBus(first, 1);
    await createBus(second, 1);
    const holder = await enrolled([first, second]);
    const oldest = await enrolled([first]);
    const newest = await enrolled([first, second]);

    await call('delete', `/event-passengers/${holder.id}`).expect(204);

    await expect(seatOf(oldest, first)).resolves.toBe('1-1');
    await expect(seatOf(newest, first)).resolves.toBeNull();
    await expect(seatOf(newest, second)).resolves.toBe('1-1');
  });

  it('deve liberar as poltronas do dia cancelado sem realocar, e só as dele', async () => {
    const [first, second] = dayIds;
    await createBus(first, 1);
    await createBus(second, 1);
    const holder = await enrolled([first, second]);
    const waiting = await enrolled([first]);

    await call('patch', `/event-days/${first}/cancel`).expect(200);

    await expect(seatOf(holder, first)).resolves.toBeNull();
    await expect(seatOf(waiting, first)).resolves.toBeNull();
    await expect(seatOf(holder, second)).resolves.toBe('1-1');

    // Sair da inscrição depois também não entrega poltrona no dia cancelado.
    await call('delete', `/event-passengers/${holder.id}`).expect(204);
    await expect(seatOf(waiting, first)).resolves.toBeNull();
  });

  it('deve liberar todas as poltronas quando o evento é cancelado', async () => {
    await Promise.all(dayIds.map((dayId) => createBus(dayId, 1)));
    await enrolled([...dayIds]);

    await call('patch', `/events/${eventId}/cancel`).expect(200);

    await expect(ctx.prisma.eventPassengerDay.count({ where: { busId: { not: null } } })).resolves.toBe(0);
    await expect(ctx.prisma.eventPassengerDay.count()).resolves.toBe(3);
  });

  it('deve purgar o evento finalizado que tem poltronas ocupadas', async () => {
    await createBus(dayIds[0], 1);
    await enrolled([...dayIds]);
    await ctx.prisma.event.update({ where: { id: eventId }, data: { status: EventStatus.FINISHED } });

    await ctx.app.get(EventRetentionService).purgeExpiredEvents(new Date('2030-01-01T12:00:00Z'));

    await expect(ctx.prisma.event.count()).resolves.toBe(0);
    await expect(ctx.prisma.bus.count()).resolves.toBe(0);
  });

  function moveSeat(enrollment: EnrollmentBody, dayId: string, busId: string, seatNumber: number): request.Test {
    return call('patch', `/event-passengers/${enrollment.id}/days/${dayId}/seat`, { busId, seatNumber });
  }

  it('deve trocar para outro ônibus do dia, liberar a poltrona anterior e registrar uma vez na auditoria', async () => {
    const [first, second] = dayIds;
    await createBus(first, 2, 1);
    const targetBusId = await createBus(first, 2, 2);
    await createBus(second, 1);
    const holder = await enrolled([first, second]);

    const response = await moveSeat(holder, first, targetBusId, 2).expect(200);
    await moveSeat(holder, first, targetBusId, 2).expect(200);

    expect(response.body).toEqual({
      eventPassengerId: holder.id,
      eventDayId: first,
      busId: targetBusId,
      busNumber: 2,
      seatNumber: 2,
    });
    await expect(seatOf(holder, first)).resolves.toBe('2-2');
    await expect(seatOf(holder, second)).resolves.toBe('1-1');
    await expect(seatOf(await enrolled([first]), first)).resolves.toBe('1-1');
    const logs = await ctx.prisma.auditLog.findMany({ where: { entity: 'EventPassengerDay', action: 'UPDATE' } });
    const moves = logs.filter(({ details }) => (details as { oldValues: { busId: unknown } }).oldValues.busId !== null);
    expect(moves).toHaveLength(1);
  });

  it('deve deixar só uma de duas trocas simultâneas ficar com a poltrona', async () => {
    const [day] = dayIds;
    const busId = await createBus(day, 3);
    const contenders = [await enrolled([day]), await enrolled([day])];

    // Segura o dia até as duas chegarem à trava dele: garante que a disputa acontece de verdade.
    const { responses } = await ctx.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM event_days WHERE id = ${day}::uuid FOR UPDATE`;
        const requests = contenders.map((ep) =>
          moveSeat(ep, day, busId, 3).then(({ status, body }) => ({ status, code: (body as { code?: string }).code })),
        );
        await waitForBlockedConnections(ctx.prisma, 2);

        return { responses: Promise.all(requests) };
      },
      { timeout: 10000 },
    );
    const results = await responses;

    expect(results.sort((a, b) => a.status - b.status)).toEqual([
      { status: 200, code: undefined },
      { status: 409, code: 'SEAT_TAKEN' },
    ]);
    await expect(ctx.prisma.eventPassengerDay.count({ where: { busId, seatNumber: 3 } })).resolves.toBe(1);
  });

  it('deve recusar a troca quando o evento é cancelado no meio dela', async () => {
    const [day] = dayIds;
    const busId = await createBus(day, 2);
    const holder = await enrolled([day]);

    const { response } = await ctx.prisma.$transaction(
      async (tx) => {
        await tx.event.update({ where: { id: eventId }, data: { status: EventStatus.CANCELLED } });
        const response = moveSeat(holder, day, busId, 2).then(({ status }) => status);
        await waitForBlockedConnections(ctx.prisma, 1);

        return { response };
      },
      { timeout: 10000 },
    );

    await expect(response).resolves.toBe(409);
  });

  it('deve recusar no banco poltrona repetida, pela metade ou em ônibus de outro dia', async () => {
    const [day, otherDay] = dayIds;
    const busId = await createBus(day, 1);
    const otherDayBusId = await createBus(otherDay, 1);
    await enrolled([day]);
    const waiting = await enrolled([day]);
    const where = { eventPassengerId_eventDayId: { eventPassengerId: waiting.id, eventDayId: day } };

    await expect(ctx.prisma.eventPassengerDay.update({ where, data: { busId, seatNumber: 1 } })).rejects.toMatchObject({
      code: 'P2002',
    });
    await expect(ctx.prisma.eventPassengerDay.update({ where, data: { busId } })).rejects.toThrow();
    await expect(
      ctx.prisma.eventPassengerDay.update({ where, data: { busId: otherDayBusId, seatNumber: 1 } }),
    ).rejects.toMatchObject({ code: 'P2003' });
  });
});
