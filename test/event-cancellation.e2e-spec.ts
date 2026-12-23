import request from 'supertest';
import { EventStatus, EventType, UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables, waitForBlockedConnections } from './support/database';

const PASSWORD = 'SenhaForte@123';

describe('Cancelamento de evento e de dias (e2e)', () => {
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

  afterAll(async () => {
    await ctx.close();
  });

  function cancelDay(dayId: string): request.Test {
    return request(ctx.app.getHttpServer())
      .patch(`/event-days/${dayId}/cancel`)
      .set('Authorization', `Bearer ${token}`);
  }

  it('deve cancelar o evento quando os dois últimos dias ativos são cancelados ao mesmo tempo', async () => {
    const [firstDay = '', secondDay = '', thirdDay = ''] = dayIds;
    await cancelDay(thirdDay).expect(200);

    // Segura as linhas dos dias até as duas requisições estarem em andamento: sem a trava do evento,
    // ambas já teriam contado 2 dias ativos e nenhuma cancelaria o evento.
    const { responses } = await ctx.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM event_days WHERE event_id = ${eventId}::uuid FOR UPDATE`;
        const requests = [firstDay, secondDay].map((dayId) => cancelDay(dayId).then(({ status }) => status));
        await waitForBlockedConnections(ctx.prisma, 2);

        return { responses: Promise.all(requests) };
      },
      { timeout: 10000 },
    );

    await expect(responses).resolves.toEqual([200, 200]);
    await expect(ctx.prisma.event.findUniqueOrThrow({ where: { id: eventId } })).resolves.toMatchObject({
      status: EventStatus.CANCELLED,
    });
  });

  it('deve responder 409 e não cancelar quando o evento é encerrado no meio do cancelamento', async () => {
    const { response } = await ctx.prisma.$transaction(
      async (tx) => {
        await tx.event.update({ where: { id: eventId }, data: { status: EventStatus.CLOSED } });
        const response = request(ctx.app.getHttpServer())
          .patch(`/events/${eventId}/cancel`)
          .set('Authorization', `Bearer ${token}`)
          .then(({ status }) => status);
        await waitForBlockedConnections(ctx.prisma, 1);

        return { response };
      },
      { timeout: 10000 },
    );

    await expect(response).resolves.toBe(409);
    await expect(ctx.prisma.event.findUniqueOrThrow({ where: { id: eventId } })).resolves.toMatchObject({
      status: EventStatus.CLOSED,
    });
    await expect(ctx.prisma.eventDay.count({ where: { eventId, status: 'ACTIVE' } })).resolves.toBe(3);
  });
});
