import request from 'supertest';
import type { CongregationTeamMembersResponse } from '../src/congregation-team/interfaces/congregation-team-response.interface';
import type { DashboardResponse } from '../src/dashboard/interfaces/congregation-dashboard-response.interface';
import { EventStatus, EventType, UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const PASSWORD = 'SenhaForte@123';
const ROLES = [UserRole.CONGREGATION_COORDINATOR, UserRole.CONGREGATION_ASSISTANT] as const;

describe('Visão geral da congregação (e2e)', () => {
  let ctx: TestAppContext;
  let eventId: string;
  let ownId: string;
  let otherId: string;
  let circuitToken: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await truncateAllTables(ctx.prisma);

    const circuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito SP-17', city: 'São Paulo', state: 'SP' },
    });
    const own = await ctx.prisma.congregation.create({
      data: { name: 'Jardim Paulista', code: 'C-1', circuitId: circuit.id },
    });
    const other = await ctx.prisma.congregation.create({
      data: { name: 'Cambuí', code: 'C-2', circuitId: circuit.id },
    });
    ownId = own.id;
    otherId = other.id;

    const circuitUser = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      email: 'circuit@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });

    for (const role of ROLES) {
      await createTestUser(ctx.prisma, ctx.hashing, {
        circuitId: circuit.id,
        congregationId: own.id,
        email: emailOf(role),
        password: PASSWORD,
        role,
      });
    }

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
        createdById: circuitUser.id,
        eventDays: {
          create: [1, 2, 3].map((dayNumber) => ({
            dayNumber,
            date: new Date(`2027-07-0${dayNumber}T00:00:00Z`),
            label: `Dia ${dayNumber}`,
            departureTime: '06:30',
            returnTime: '18:00',
            status: dayNumber === 3 ? 'CANCELLED' : 'ACTIVE',
          })),
        },
      },
      include: { eventDays: { orderBy: { dayNumber: 'asc' } } },
    });
    const [first, second, cancelled] = event.eventDays.map(({ id }) => id) as [string, string, string];
    eventId = event.id;

    // Dia 1 com ônibus, dia 2 sem, dia 3 cancelado com ônibus.
    await ctx.prisma.bus.createMany({
      data: [first, cancelled].map((eventDayId) => ({ eventDayId, capacity: 5, number: 1 })),
    });

    circuitToken = (await loginAs(ctx.app, 'circuit@suoac.test', PASSWORD)).accessToken;
    await enroll('Ana da Própria', '100000001', ownId, [first, second]);
    await enroll('Zeca de Fora', '100000002', otherId, [first]);
    await enroll('Yara de Fora', '100000003', otherId, [first]);
  });

  afterAll(async () => {
    await ctx.close();
  });

  function emailOf(role: UserRole): string {
    return `${role.toLowerCase()}@suoac.test`;
  }

  async function enroll(name: string, rg: string, congregationId: string, dayIds: string[]): Promise<void> {
    await request(ctx.app.getHttpServer())
      .post(`/events/${eventId}/passengers`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .send({ name, rg, congregationId, dayIds })
      .expect(201);
  }

  async function getAs(role: UserRole, path: string): Promise<request.Response> {
    const { accessToken } = await loginAs(ctx.app, emailOf(role), PASSWORD);

    return request(ctx.app.getHttpServer()).get(path).set('Authorization', `Bearer ${accessToken}`);
  }

  it.each(ROLES)('deve contar as poltronas do circuito sem expor quem é de outra congregação para %s', async (role) => {
    // Pedir a outra congregação não muda o escopo.
    const response = await getAs(role, `/events/${eventId}/dashboard?congregationId=${otherId}`);
    const body = response.body as DashboardResponse;

    expect(response.status).toBe(200);
    // 5 lugares menos os 3 ocupados pelas duas congregações; sem ônibus e cancelado respondem null.
    expect(body.event.days.map(({ freeSeats }) => freeSeats)).toEqual([2, null, null]);
    expect(body.passengersByDay.map(({ freeSeats }) => freeSeats)).toEqual([2, null, null]);
    expect(body.passengersByDay.map(({ totalPassengers }) => totalPassengers)).toEqual([1, 1, 0]);
    expect(body.congregation?.id).toBe(ownId);
    expect(body.stats.totalPassengers).toBe(1);
    expect(body.pendingPassengers.map(({ passengerName }) => passengerName)).toEqual(['Ana da Própria']);
    expect(response.text).not.toMatch(/de Fora/);
    expect(response.text).not.toContain(otherId);
  });

  it.each(ROLES)('deve recusar a lista de inscritos de outra congregação para %s', async (role) => {
    const own = await getAs(role, `/events/${eventId}/passengers?congregationId=${ownId}`);
    const other = await getAs(role, `/events/${eventId}/passengers?congregationId=${otherId}`);

    expect(own.status).toBe(200);
    expect(own.text).toContain('Ana da Própria');
    expect(own.text).not.toMatch(/de Fora/);
    expect(other.status).toBe(403);
  });

  it.each(ROLES)('deve listar a equipe da própria congregação, sem contatos, para %s', async (role) => {
    const response = await getAs(role, `/congregations/${ownId}/team/members`);
    const { members } = response.body as CongregationTeamMembersResponse;

    expect(response.status).toBe(200);
    expect(members.map((member) => member.role)).toEqual([...ROLES]);
    expect(members.map((member) => Object.keys(member).sort())).toEqual([
      ['id', 'name', 'role'],
      ['id', 'name', 'role'],
    ]);
    expect((await getAs(role, `/congregations/${otherId}/team/members`)).status).toBe(403);
  });

  it('deve listar uma vez quem trocou de papel sem o vínculo acompanhar', async () => {
    const { id } = await ctx.prisma.user.findUniqueOrThrow({
      where: { email: emailOf(UserRole.CONGREGATION_ASSISTANT) },
    });
    await ctx.prisma.userCongregation.create({
      data: { userId: id, congregationId: ownId, role: UserRole.CONGREGATION_ASSISTANT },
    });
    await request(ctx.app.getHttpServer())
      .patch(`/users/${id}`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .send({ role: UserRole.CONGREGATION_COORDINATOR })
      .expect(200);

    const response = await getAs(UserRole.CONGREGATION_COORDINATOR, `/congregations/${ownId}/team/members`);
    const { members } = response.body as CongregationTeamMembersResponse;

    expect(members.filter((member) => member.id === id)).toEqual([
      expect.objectContaining({ role: UserRole.CONGREGATION_COORDINATOR }),
    ]);
  });

  it.each(ROLES)('deve responder a congregação pedida a quem cuida de duas, para %s', async (role) => {
    const { id } = await ctx.prisma.user.findUniqueOrThrow({ where: { email: emailOf(role) } });
    await ctx.prisma.userCongregation.createMany({
      data: [ownId, otherId].map((congregationId) => ({ userId: id, congregationId, role })),
    });

    for (const [congregationId, names] of [
      [ownId, ['Ana da Própria']],
      [otherId, ['Yara de Fora', 'Zeca de Fora']],
    ] as const) {
      const dashboard = await getAs(role, `/events/${eventId}/dashboard?congregationId=${congregationId}`);
      const passengers = await getAs(role, `/events/${eventId}/passengers?congregationId=${congregationId}`);
      const team = await getAs(role, `/congregations/${congregationId}/team/members`);
      const { congregation, pendingPassengers } = dashboard.body as DashboardResponse;
      const { data } = passengers.body as { data: { passenger: { name: string } }[] };

      expect(congregation?.id).toBe(congregationId);
      expect(pendingPassengers.map(({ passengerName }) => passengerName)).toEqual(names);
      expect(data.map(({ passenger }) => passenger.name)).toEqual(names);
      expect(team.status).toBe(200);
    }
  });

  it('não deve abater a dívida de um passageiro com o crédito de outro', async () => {
    const [ana] = await ctx.prisma.eventPassenger.findMany({ where: { eventId, congregationId: ownId } });
    const [firstDay] = await ctx.prisma.eventDay.findMany({ where: { eventId }, orderBy: { dayNumber: 'asc' } });
    await enroll('Bruno da Própria', '100000004', ownId, [firstDay!.id]);
    // Ana paga os dois dias e fica só com um: 40 de crédito, o mesmo que Bruno deve.
    await request(ctx.app.getHttpServer())
      .post(`/event-passengers/${ana!.id}/payments`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .send({ amount: 80, paidAt: '2026-01-01T12:00:00Z' })
      .expect(201);
    await request(ctx.app.getHttpServer())
      .patch(`/event-passengers/${ana!.id}/days`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .send({ dayIds: [firstDay!.id] })
      .expect(200);

    const response = await getAs(UserRole.CONGREGATION_COORDINATOR, `/events/${eventId}/dashboard`);
    const { stats, totalOutstanding, totalPendingPassengers } = response.body as DashboardResponse;

    expect(stats).toMatchObject({ totalExpected: '80.00', totalReceived: '80.00', totalPending: '0.00' });
    expect(totalPendingPassengers).toBe(1);
    expect(totalOutstanding).toBe('40.00');
  });
});
