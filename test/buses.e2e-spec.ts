import request from 'supertest';
import { AuditRecorder } from '../src/audit-log/audit-recorder.service';
import type { BusResponse } from '../src/buses/interfaces/bus-response.interface';
import { EventDayStatus, EventStatus, EventType, UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const PASSWORD = 'SenhaForte@123';

describe('Ônibus por dia do evento (e2e)', () => {
  let ctx: TestAppContext;
  let eventId: string;
  let dayIds: string[];
  let token: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await truncateAllTables(ctx.prisma);

    const circuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito SP-17', city: 'São Paulo', state: 'SP' },
    });
    const coordinator = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      email: 'circuit@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });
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
    dayIds = event.eventDays.map((day) => day.id);
    token = (await loginAs(ctx.app, 'circuit@suoac.test', PASSWORD)).accessToken;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await ctx.close();
  });

  function createBuses(eventDayIds: string[], quantity: number): request.Test {
    return request(ctx.app.getHttpServer())
      .post(`/events/${eventId}/buses`)
      .set('Authorization', `Bearer ${token}`)
      .send({ eventDayIds, quantity });
  }

  it('deve criar 2 ônibus em cada um dos 3 dias, com auditoria', async () => {
    const response = await createBuses([...dayIds].reverse(), 2).expect(201);
    const buses = response.body as BusResponse[];

    expect(buses.map(({ eventDayId, number }) => [eventDayId, number])).toEqual(
      dayIds.flatMap((dayId) => [
        [dayId, 1],
        [dayId, 2],
      ]),
    );
    await expect(ctx.prisma.bus.count()).resolves.toBe(6);
    await expect(ctx.prisma.auditLog.count({ where: { entity: 'Bus', action: 'CREATE' } })).resolves.toBe(6);
  });

  it('não deve deixar ônibus gravado quando algo falha depois da inserção', async () => {
    jest.spyOn(ctx.app.get(AuditRecorder), 'recordMany').mockRejectedValueOnce(new Error('falha simulada'));

    await createBuses(dayIds, 2).expect(500);

    await expect(ctx.prisma.bus.count()).resolves.toBe(0);
  });

  it('não deve repetir número em envios simultâneos no mesmo dia', async () => {
    const [dayId = ''] = dayIds;
    const responses = await Promise.all([1, 2, 3, 4].map(() => createBuses([dayId], 5)));

    expect(responses.map(({ status }) => status)).toEqual([201, 201, 201, 201]);
    const buses = await ctx.prisma.bus.findMany({ where: { eventDayId: dayId }, orderBy: { number: 'asc' } });
    expect(buses.map(({ number }) => number)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
  });

  it('deve recusar o envio inteiro quando um dos dias está cancelado', async () => {
    await ctx.prisma.eventDay.update({ where: { id: dayIds[1] }, data: { status: EventDayStatus.CANCELLED } });

    const response = await createBuses(dayIds, 1).expect(409);

    expect(response.body).toMatchObject({ code: 'EVENT_DAY_CANCELLED' });
    await expect(ctx.prisma.bus.count()).resolves.toBe(0);
  });

  it('deve registrar na auditoria os ônibus que saem com o dia e com o evento em rascunho', async () => {
    const [firstDay = ''] = dayIds;
    await createBuses(dayIds, 1).expect(201);
    await ctx.prisma.event.update({ where: { id: eventId }, data: { status: EventStatus.DRAFT } });

    await request(ctx.app.getHttpServer())
      .delete(`/event-days/${firstDay}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);
    await request(ctx.app.getHttpServer())
      .delete(`/events/${eventId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);

    const logs = await ctx.prisma.auditLog.findMany({ where: { action: 'DELETE' }, orderBy: { createdAt: 'asc' } });
    const removedDays = logs.map(({ entity, details }) => [
      entity,
      (details as { oldValues: { buses: { eventDayId: string }[] } }).oldValues.buses.map(
        ({ eventDayId }) => eventDayId,
      ),
    ]);
    expect(removedDays).toEqual([
      ['EventDay', [firstDay]],
      ['Event', dayIds.slice(1)],
    ]);
    await expect(ctx.prisma.bus.count()).resolves.toBe(0);
  });

  it('deve responder 400 quando o label tem caractere nulo, que o banco não aceita', async () => {
    const response = await request(ctx.app.getHttpServer())
      .post(`/events/${eventId}/buses`)
      .set('Authorization', `Bearer ${token}`)
      .send({ eventDayIds: dayIds, quantity: 1, label: 'ABC\u00001234' })
      .expect(400);

    expect(response.body).toMatchObject({ fields: [{ field: 'label' }] });
  });
});
