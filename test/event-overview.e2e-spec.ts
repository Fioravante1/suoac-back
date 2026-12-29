import request from 'supertest';
import type { EventOverviewResponse } from '../src/dashboard/interfaces/event-overview-response.interface';
import type { Congregation } from '../src/generated/prisma/client';
import { EventStatus, EventType, UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const PASSWORD = 'SenhaForte@123';

describe('Visão geral do evento (e2e)', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
    await truncateAllTables(ctx.prisma);
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('deve montar o ranking das participantes e as pendências com dados reais', async () => {
    const circuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito SP-17', city: 'São Paulo', state: 'SP' },
    });
    const createCongregation = (name: string, code: string): Promise<Congregation> =>
      ctx.prisma.congregation.create({ data: { name, code, circuitId: circuit.id } });
    const central = await createCongregation('Central', 'C-1');
    const disabled = await createCongregation('Desativada', 'C-2');
    const empty = await createCongregation('Cidade Alta', 'C-3');
    await createCongregation('Fora do evento', 'C-4');
    const coordinator = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      email: 'circuit@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });
    const event = await ctx.prisma.event.create({
      data: {
        title: 'Assembleia',
        type: EventType.ASSEMBLY,
        ticketPrice: 40,
        status: EventStatus.OPEN,
        registrationDeadline: new Date('2099-06-01T00:00:00Z'),
        paymentDeadline: new Date('2099-06-10T00:00:00Z'),
        venue: 'Salão de Assembleias',
        circuitId: circuit.id,
        createdById: coordinator.id,
        allCongregations: false,
        participatingCongregations: {
          create: [central, disabled, empty].map(({ id }) => ({ congregationId: id })),
        },
        eventDays: {
          create: {
            dayNumber: 1,
            date: new Date('2099-07-01T00:00:00Z'),
            label: 'Dia 1',
            departureTime: '06:30',
            returnTime: '18:00',
          },
        },
      },
      include: { eventDays: true },
    });
    const [day] = event.eventDays;
    await ctx.prisma.bus.create({ data: { eventDayId: day!.id, capacity: 2, number: 1 } });

    const { accessToken } = await loginAs(ctx.app, 'circuit@suoac.test', PASSWORD);
    const enroll = (name: string, rg: string, congregationId: string, extra: object = {}): request.Test =>
      request(ctx.app.getHttpServer())
        .post(`/events/${event.id}/passengers`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name, rg, congregationId, dayIds: [day!.id], ...extra })
        .expect(201);
    await enroll('Ana', '100000001', central.id);
    await enroll('Bia', '100000002', central.id, { exemptionReason: 'Voluntária' });
    await enroll('Caio', '100000003', disabled.id);
    await ctx.prisma.eventPassenger.updateMany({
      where: { eventId: event.id, congregationId: disabled.id },
      data: { paidAmount: 40, paymentStatus: 'PAID' },
    });
    await ctx.prisma.congregationEventStatus.create({
      data: { eventId: event.id, congregationId: disabled.id, status: 'FINALIZED' },
    });

    // Outro evento do circuito, com inscrito e lista finalizada: nada dele pode aparecer na resposta.
    const ana = await ctx.prisma.passenger.findFirstOrThrow({ where: { name: 'Ana' } });
    await ctx.prisma.event.create({
      data: {
        title: 'Outra assembleia',
        type: EventType.ASSEMBLY,
        ticketPrice: 90,
        status: EventStatus.OPEN,
        registrationDeadline: new Date('2099-08-01T00:00:00Z'),
        paymentDeadline: new Date('2099-08-10T00:00:00Z'),
        venue: 'Salão de Assembleias',
        circuitId: circuit.id,
        createdById: coordinator.id,
        eventPassengers: {
          create: {
            totalAmount: 90,
            passengerId: ana.id,
            congregationId: central.id,
            registeredById: coordinator.id,
          },
        },
        congregationEventStatus: { create: { congregationId: central.id, status: 'FINALIZED' } },
      },
    });
    await ctx.prisma.congregation.update({ where: { id: disabled.id }, data: { isActive: false } });

    const response = await request(ctx.app.getHttpServer())
      .get(`/events/${event.id}/overview`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    expect(response.body as EventOverviewResponse).toEqual({
      congregations: [
        {
          congregationId: disabled.id,
          name: 'Desativada',
          passengers: 1,
          totalExpected: '40.00',
          totalReceived: '40.00',
          paidPercentage: 100,
          listStatus: 'FINALIZED',
        },
        {
          congregationId: central.id,
          name: 'Central',
          passengers: 2,
          totalExpected: '40.00',
          totalReceived: '0.00',
          paidPercentage: 0,
          listStatus: 'PENDING',
        },
        {
          congregationId: empty.id,
          name: 'Cidade Alta',
          passengers: 0,
          totalExpected: '0.00',
          totalReceived: '0.00',
          paidPercentage: null,
          listStatus: 'PENDING',
        },
      ],
      alerts: [
        {
          type: 'PASSENGERS_WITHOUT_SEAT',
          severity: 'critical',
          eventDayId: day!.id,
          dayLabel: 'Dia 1',
          withoutSeat: 1,
        },
        {
          type: 'DAY_CAPACITY',
          severity: 'critical',
          eventDayId: day!.id,
          dayLabel: 'Dia 1',
          occupied: 2,
          capacity: 2,
          free: 0,
          percentage: 100,
        },
        {
          type: 'CONGREGATION_WITHOUT_PASSENGERS',
          severity: 'warning',
          count: 1,
          congregations: [{ congregationId: empty.id, name: 'Cidade Alta' }],
        },
        {
          type: 'LOWEST_PAYMENT',
          severity: 'warning',
          congregationId: central.id,
          name: 'Central',
          paidPercentage: 0,
          pendingAmount: '40.00',
        },
        { type: 'PENDING_PAYMENTS', severity: 'warning', count: 1, amount: '40.00' },
      ],
    });
  });
});
