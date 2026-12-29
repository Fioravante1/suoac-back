import request from 'supertest';
import { EncryptionService } from '../src/common/encryption/encryption.service';
import type { PaginatedPassengerResponse } from '../src/event-passengers/interfaces/event-passenger-response.interface';
import { EventDayStatus, EventStatus, EventType, PaymentStatus, UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables, waitForBlockedConnections } from './support/database';

const PASSWORD = 'SenhaForte@123';

interface EnrollmentInput {
  name: string;
  rg: string;
  congregationId: string;
  dayIds: string[];
  totalAmount: number;
  paidAmount?: number;
  paymentStatus?: PaymentStatus;
  createdAt: string;
  /** Dias em que a inscrição tem poltrona. */
  seatedDayIds?: string[];
}

describe('Busca, ordenação e totais dos inscritos do evento (e2e)', () => {
  let ctx: TestAppContext;
  let eventId: string;
  let coordinatorId: string;
  let friday: string;
  let saturday: string;
  let cancelledDay: string;
  let north: string;
  let south: string;
  let token: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await truncateAllTables(ctx.prisma);

    const circuit = await ctx.prisma.circuit.create({ data: { name: 'SP-17', city: 'São Paulo', state: 'SP' } });
    const createCongregation = async (name: string, code: string): Promise<string> =>
      (await ctx.prisma.congregation.create({ data: { name, code, circuitId: circuit.id } })).id;
    north = await createCongregation('Norte', 'N-1');
    south = await createCongregation('Sul', 'S-1');
    const coordinator = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      email: 'circuit@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });
    coordinatorId = coordinator.id;
    await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      congregationId: south,
      email: 'south@suoac.test',
      password: PASSWORD,
      role: UserRole.CONGREGATION_COORDINATOR,
    });
    const event = await ctx.prisma.event.create({
      data: {
        title: 'Congresso Regional',
        type: EventType.REGIONAL_CONVENTION,
        ticketPrice: 40,
        status: EventStatus.OPEN,
        registrationDeadline: new Date('2099-06-01T00:00:00Z'),
        paymentDeadline: new Date('2099-06-10T00:00:00Z'),
        venue: 'Salão de Assembleias',
        circuitId: circuit.id,
        createdById: coordinator.id,
        eventDays: {
          create: ['Sexta', 'Sábado', 'Domingo'].map((label, index) => ({
            label,
            dayNumber: index + 1,
            date: new Date(`2099-07-0${index + 1}T00:00:00Z`),
            departureTime: '06:30',
            returnTime: '18:00',
            status: label === 'Domingo' ? EventDayStatus.CANCELLED : EventDayStatus.ACTIVE,
          })),
        },
      },
      include: { eventDays: { orderBy: { dayNumber: 'asc' } } },
    });
    eventId = event.id;
    [friday, saturday, cancelledDay] = event.eventDays.map(({ id }) => id) as [string, string, string];
    token = (await loginAs(ctx.app, 'circuit@suoac.test', PASSWORD)).accessToken;

    const busByDay = new Map<string, string>();
    for (const eventDayId of [friday, saturday]) {
      busByDay.set(eventDayId, (await ctx.prisma.bus.create({ data: { eventDayId, number: 1 } })).id);
    }

    const enrollments: EnrollmentInput[] = [
      // Deve 40; sem poltrona só no dia cancelado.
      {
        name: 'Ana Souza',
        rg: '12345678X',
        congregationId: south,
        dayIds: [friday, saturday, cancelledDay],
        seatedDayIds: [friday, saturday],
        totalAmount: 80,
        paidAmount: 40,
        paymentStatus: PaymentStatus.PARTIAL,
        createdAt: '2026-01-01T10:00:00Z',
      },
      // Deve 80; sem poltrona no sábado.
      {
        name: 'Bruno Lima',
        rg: '200000002',
        congregationId: north,
        dayIds: [friday, saturday],
        seatedDayIds: [friday],
        totalAmount: 80,
        createdAt: '2026-01-02T10:00:00Z',
      },
      // Pagou a mais: não deve nada.
      {
        name: 'Carla Dias',
        rg: '300000003',
        congregationId: north,
        dayIds: [friday],
        seatedDayIds: [friday],
        totalAmount: 40,
        paidAmount: 80,
        paymentStatus: PaymentStatus.PAID,
        createdAt: '2026-01-04T10:00:00Z',
      },
      // Isento: não deve nada, mesmo com total maior que o pago.
      {
        name: 'Davi Souza',
        rg: '400000004',
        congregationId: south,
        dayIds: [saturday],
        totalAmount: 40,
        paymentStatus: PaymentStatus.EXEMPT,
        createdAt: '2026-01-03T10:00:00Z',
      },
    ];
    for (const [index, enrollment] of enrollments.entries()) {
      await createEnrollment(enrollment, index + 1, busByDay);
    }
  });

  async function createEnrollment(
    input: EnrollmentInput,
    seatNumber: number,
    busByDay: Map<string, string>,
  ): Promise<void> {
    const encryption = ctx.app.get(EncryptionService);
    const passenger = await ctx.prisma.passenger.create({
      data: {
        name: input.name,
        rgEncrypted: encryption.encrypt(input.rg),
        rgHash: encryption.hash(input.rg),
        congregationId: input.congregationId,
      },
    });
    const { id: eventPassengerId } = await ctx.prisma.eventPassenger.create({
      data: {
        eventId,
        passengerId: passenger.id,
        congregationId: input.congregationId,
        registeredById: coordinatorId,
        totalAmount: input.totalAmount,
        paidAmount: input.paidAmount ?? 0,
        paymentStatus: input.paymentStatus ?? PaymentStatus.PENDING,
        createdAt: new Date(input.createdAt),
      },
    });
    await ctx.prisma.eventPassengerDay.createMany({
      data: input.dayIds.map((eventDayId) => ({
        eventPassengerId,
        eventDayId,
        ...(input.seatedDayIds?.includes(eventDayId) && { busId: busByDay.get(eventDayId), seatNumber }),
      })),
    });
  }

  async function list(query: object = {}, accessToken = token): Promise<PaginatedPassengerResponse> {
    const response = await request(ctx.app.getHttpServer())
      .get(`/events/${eventId}/passengers`)
      .query(query)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    return response.body as PaginatedPassengerResponse;
  }

  async function listNames(query: object): Promise<string[]> {
    return (await list(query)).data.map(({ passenger }) => passenger.name);
  }

  it.each(['12.345.678-x', '12345678X'])('deve achar a mesma pessoa pelo RG %s', async (q) => {
    expect(await listNames({ q })).toEqual(['Ana Souza']);
  });

  it.each(['123-4', '1.2.34', '1234'])('deve achar pelo RG %s quem foi cadastrado como 123-4', async (q) => {
    await request(ctx.app.getHttpServer())
      .post(`/events/${eventId}/passengers`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Elisa Rocha', rg: '123-4', congregationId: north, dayIds: [friday] })
      .expect(201);

    expect(await listNames({ q })).toEqual(['Elisa Rocha']);
  });

  it('deve usar name quando q vem só com espaços', async () => {
    expect(await listNames({ q: '   ', name: 'bruno' })).toEqual(['Bruno Lima']);
  });

  it('deve fechar going e notGoing com o total mesmo com inscrição gravada no meio da leitura', async () => {
    // Segura a leitura dos dias, já com o total contado, e grava outra inscrição nesse intervalo.
    const { response } = await ctx.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE event_days IN ACCESS EXCLUSIVE MODE`;
        const response = list({ q: 'lima' });
        // Lista, facet withoutSeat e facet byDay: as três leem os dias.
        await waitForBlockedConnections(ctx.prisma, 3);
        const passenger = await tx.passenger.create({
          data: { name: 'Fabio Lima', rgEncrypted: 'cifrado', rgHash: 'hash-fabio', congregationId: north },
        });
        await tx.eventPassenger.create({
          data: {
            eventId,
            passengerId: passenger.id,
            congregationId: north,
            registeredById: coordinatorId,
            totalAmount: 80,
            eventPassengerDays: { create: [friday, saturday].map((eventDayId) => ({ eventDayId })) },
          },
        });

        return { response };
      },
      { timeout: 10000 },
    );
    const { facets } = await response;

    expect(facets.byDay.map(({ going, notGoing }) => ({ going, notGoing }))).toEqual([
      { going: 1, notGoing: 0 },
      { going: 1, notGoing: 0 },
    ]);
  });

  it.each([
    ['congregation', ['Bruno Lima', 'Carla Dias', 'Ana Souza', 'Davi Souza']],
    ['openAmount', ['Bruno Lima', 'Ana Souza', 'Carla Dias', 'Davi Souza']],
    ['recent', ['Carla Dias', 'Davi Souza', 'Bruno Lima', 'Ana Souza']],
  ])('deve ordenar por %s', async (sort, names) => {
    expect(await listNames({ sort })).toEqual(names);
  });

  it.each(['name', 'congregation', 'openAmount', 'recent'])(
    'deve percorrer as páginas de %s sem repetir nem pular quem empata',
    async (sort) => {
      const sameMoment = new Date('2026-02-01T10:00:00Z');
      await ctx.prisma.passenger.updateMany({ data: { name: 'Homônimo' } });
      await ctx.prisma.eventPassenger.updateMany({
        data: {
          createdAt: sameMoment,
          congregationId: north,
          paymentStatus: 'PENDING',
          totalAmount: 40,
          paidAmount: 0,
        },
      });

      const pages = await Promise.all([1, 2, 3, 4].map((page) => list({ sort, page, limit: 1 })));
      const ids = pages.flatMap(({ data }) => data.map(({ id }) => id));

      expect(ids).toHaveLength(4);
      expect(ids).toEqual([...ids].sort());
      expect(new Set(ids).size).toBe(4);
    },
  );

  it('deve distinguir ao menos um dia de todos os dias', async () => {
    const eventDayIds = `${friday},${saturday}`;

    expect((await list({ eventDayIds })).meta.total).toBe(4);
    expect(await listNames({ eventDayIds, daysMatch: 'all', sort: 'recent' })).toEqual(['Bruno Lima', 'Ana Souza']);
  });

  it('deve filtrar quem está sem poltrona ignorando o dia cancelado', async () => {
    expect(await listNames({ withoutSeat: true, sort: 'recent' })).toEqual(['Davi Souza', 'Bruno Lima']);
  });

  it('deve combinar todos os filtros na ordenação por valor em aberto', async () => {
    const query = { q: 'lima', withoutSeat: true, eventDayIds: friday, paymentStatus: 'PENDING', sort: 'openAmount' };

    expect(await listNames(query)).toEqual(['Bruno Lima']);
  });

  it('deve totalizar as facets com a busca, sem travar pelo próprio filtro nem mudar o resumo financeiro', async () => {
    const unfiltered = await list();
    const { meta, facets, financialSummary } = await list({ q: 'souza', paymentStatus: 'PARTIAL' });

    expect(meta.total).toBe(1);
    expect(facets).toEqual({
      byStatus: {
        PENDING: { count: 0, totalAmount: '0.00', paidAmount: '0.00', openAmount: '0.00' },
        PARTIAL: { count: 1, totalAmount: '80.00', paidAmount: '40.00', openAmount: '40.00' },
        PAID: { count: 0, totalAmount: '0.00', paidAmount: '0.00', openAmount: '0.00' },
        EXEMPT: { count: 1, totalAmount: '40.00', paidAmount: '0.00', openAmount: '0.00' },
      },
      byDay: [
        { eventDayId: friday, dayNumber: 1, label: 'Sexta', going: 1, notGoing: 1 },
        { eventDayId: saturday, dayNumber: 2, label: 'Sábado', going: 2, notGoing: 0 },
      ],
      withoutSeat: 1,
    });
    expect(financialSummary).toEqual(unfiltered.financialSummary);
    expect(financialSummary.totalPassengers).toBe(4);
  });

  it('deve restringir lista e facets à congregação de quem consulta', async () => {
    const { accessToken } = await loginAs(ctx.app, 'south@suoac.test', PASSWORD);

    const { data, facets } = await list({ sort: 'openAmount' }, accessToken);

    expect(data.map(({ passenger }) => passenger.name)).toEqual(['Ana Souza', 'Davi Souza']);
    expect(facets.byStatus.PENDING.count).toBe(0);
    expect(facets.byDay.map(({ going, notGoing }) => going + notGoing)).toEqual([2, 2]);
    expect(facets.withoutSeat).toBe(1);
  });
});
