import request from 'supertest';
import type {
  PassengerImportPreviewResponse,
  PassengerImportResponse,
} from '../src/passenger-imports/interfaces/passenger-import-response.interface';
import { SeatAllocationService } from '../src/buses/seat-allocation.service';
import { EncryptionService } from '../src/common/encryption/encryption.service';
import type { Prisma } from '../src/generated/prisma/client';
import { EventStatus, EventType, UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables, waitForBlockedConnections } from './support/database';

const PASSWORD = 'SenhaForte@123';

interface ImportRow {
  line: number;
  name: string;
  rg: string;
}

function buildRows(total: number, firstRg = 100000000): ImportRow[] {
  return Array.from({ length: total }, (_, index) => ({
    line: index + 2,
    name: `Passageiro ${index + 1}`,
    rg: String(firstRg + index),
  }));
}

describe('Importação de passageiros (e2e)', () => {
  let ctx: TestAppContext;
  let circuitId: string;
  let eventId: string;
  let dayIds: string[];
  let congregationIds: { alfa: string; beta: string };
  let token: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await truncateAllTables(ctx.prisma);

    const circuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito SP-17', city: 'São Paulo', state: 'SP' },
    });
    circuitId = circuit.id;
    const alfa = await ctx.prisma.congregation.create({ data: { name: 'Alfa', code: 'C-1', circuitId } });
    const beta = await ctx.prisma.congregation.create({ data: { name: 'Beta', code: 'C-2', circuitId } });
    congregationIds = { alfa: alfa.id, beta: beta.id };

    const coordinator = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId,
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
        registrationDeadline: new Date('2999-06-01T00:00:00Z'),
        paymentDeadline: new Date('2999-06-10T00:00:00Z'),
        venue: 'Salão de Assembleias',
        circuitId,
        createdById: coordinator.id,
        eventDays: {
          create: [1, 2, 3].map((dayNumber) => ({
            dayNumber,
            date: new Date(`2999-07-0${dayNumber}T00:00:00Z`),
            label: `Dia ${dayNumber}`,
            departureTime: '06:00',
            returnTime: '18:00',
          })),
        },
      },
      include: { eventDays: { orderBy: { dayNumber: 'asc' } } },
    });

    eventId = event.id;
    dayIds = event.eventDays.map(({ id }) => id);
    token = (await loginAs(ctx.app, 'circuit@suoac.test', PASSWORD)).accessToken;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await ctx.close();
  });

  function post(path: string, body: object, accessToken = token): request.Test {
    return request(ctx.app.getHttpServer()).post(path).set('Authorization', `Bearer ${accessToken}`).send(body);
  }

  function importRows(rows: ImportRow[], congregationId = congregationIds.alfa, days = dayIds): request.Test {
    return post(`/events/${eventId}/passenger-imports`, { rows, congregationId, dayIds: days });
  }

  async function createBus(eventDayId: string, capacity: number, number = 1): Promise<void> {
    await ctx.prisma.bus.create({ data: { eventDayId, capacity, number } });
  }

  function enrollOne(row: ImportRow, congregationId: string, days: string[]): Promise<number> {
    return post(`/events/${eventId}/passengers`, { name: row.name, rg: row.rg, congregationId, dayIds: days }).then(
      ({ status }) => status,
    );
  }

  /** Cria um coordenador da congregação Alfa e devolve o token dele. */
  async function loginAsAlfa(): Promise<string> {
    await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId,
      congregationId: congregationIds.alfa,
      email: 'alfa@suoac.test',
      password: PASSWORD,
      role: UserRole.CONGREGATION_COORDINATOR,
    });

    return (await loginAs(ctx.app, 'alfa@suoac.test', PASSWORD)).accessToken;
  }

  /**
   * Mantém `hold` pendente até todos os pedidos pararem nele, um depois do outro: a disputa acontece
   * de verdade, e quem passa primeiro é o primeiro da lista.
   */
  async function runWhileHolding<T>(
    hold: (tx: Prisma.TransactionClient) => Promise<unknown>,
    starters: (() => Promise<T>)[],
  ): Promise<T[]> {
    const { pending } = await ctx.prisma.$transaction(
      async (tx) => {
        await hold(tx);
        const requests: Promise<T>[] = [];

        for (const start of starters) {
          requests.push(start());
          await waitForBlockedConnections(ctx.prisma, requests.length);
        }

        return { pending: Promise.all(requests) };
      },
      { timeout: 10000 },
    );

    return pending;
  }

  function runWhileEventLocked<T>(starters: (() => Promise<T>)[]): Promise<T[]> {
    return runWhileHolding(
      (tx) => tx.$queryRaw`SELECT id FROM events WHERE id = ${eventId}::uuid FOR UPDATE`,
      starters,
    );
  }

  /** Copia o evento do teste, com um dia só. */
  async function copyEvent(title: string, status: EventStatus, date: string): Promise<{ id: string; dayId: string }> {
    const {
      id: _id,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      ...data
    } = await ctx.prisma.event.findUniqueOrThrow({ where: { id: eventId } });
    const { id, eventDays } = await ctx.prisma.event.create({
      data: {
        ...data,
        title,
        status,
        eventDays: {
          create: [{ dayNumber: 1, date: new Date(date), label: 'Dia 1', departureTime: '06:00', returnTime: '18:00' }],
        },
      },
      include: { eventDays: true },
    });

    return { id, dayId: eventDays[0]!.id };
  }

  /** RGs inscritos mais de uma vez no evento. */
  async function repeatedRgHashes(): Promise<string[]> {
    const enrollments = await ctx.prisma.eventPassenger.findMany({
      where: { eventId },
      select: { passenger: { select: { rgHash: true } } },
    });
    const hashes = enrollments.map(({ passenger }) => passenger.rgHash);

    return hashes.filter((hash, index) => hashes.indexOf(hash) !== index);
  }

  it('não deve gravar nada na conferência e deve inscrever tudo na confirmação', async () => {
    const rows = buildRows(3);
    const preview = await post(`/events/${eventId}/passenger-imports/preview`, {
      rows,
      congregationId: congregationIds.alfa,
    }).expect(200);

    expect((preview.body as PassengerImportPreviewResponse).countByStatus.NEW).toBe(3);
    await expect(ctx.prisma.passenger.count()).resolves.toBe(0);

    await importRows(rows).expect(201);

    const enrollments = await ctx.prisma.eventPassenger.findMany({ include: { eventPassengerDays: true } });
    expect(
      enrollments.map(({ totalAmount, paidAmount, paymentStatus, eventPassengerDays }) => [
        totalAmount.toFixed(2),
        paidAmount.toFixed(2),
        paymentStatus,
        eventPassengerDays.length,
      ]),
    ).toEqual(Array.from({ length: 3 }, () => ['120.00', '0.00', 'PENDING', 3]));
  });

  it('deve ignorar todos ao reenviar a mesma lista', async () => {
    const rows = buildRows(5);
    await importRows(rows).expect(201);

    const response = await importRows(rows).expect(201);

    expect(response.body).toMatchObject({ enrolledCount: 0, createdPassengerCount: 0, alreadyEnrolledCount: 5 });
    await expect(ctx.prisma.eventPassenger.count()).resolves.toBe(5);
  });

  it('deve esconder da congregação quem inscreveu a pessoa', async () => {
    await importRows(buildRows(1), congregationIds.beta).expect(201);
    const accessToken = await loginAsAlfa();

    const path = `/events/${eventId}/passenger-imports/preview`;
    const response = await post(path, { rows: buildRows(1) }, accessToken).expect(200);

    expect((response.body as PassengerImportPreviewResponse).rows[0]?.status).toBe('ALREADY_ENROLLED');
    expect(JSON.stringify(response.body)).not.toContain('Beta');
    expect(JSON.stringify(response.body)).not.toContain(congregationIds.beta);
  });

  it('deve manter o cadastro existente e trazer o último evento não cancelado na conferência', async () => {
    await importRows(buildRows(1)).expect(201);
    const cancelled = await copyEvent('Cancelado', EventStatus.OPEN, '2999-08-01');
    const older = await copyEvent('Antigo', EventStatus.OPEN, '2998-01-01');
    const next = await copyEvent('Próximo', EventStatus.OPEN, '2999-09-01');

    for (const { id, dayId } of [cancelled, older]) {
      await post(`/events/${id}/passenger-imports`, {
        rows: buildRows(1),
        congregationId: congregationIds.alfa,
        dayIds: [dayId],
      }).expect(201);
    }

    await ctx.prisma.event.update({ where: { id: cancelled.id }, data: { status: EventStatus.CANCELLED } });

    const response = await post(`/events/${next.id}/passenger-imports/preview`, {
      rows: [{ line: 2, name: 'Outro Nome', rg: '10.000.000-0' }],
      congregationId: congregationIds.alfa,
    }).expect(200);

    expect((response.body as PassengerImportPreviewResponse).rows[0]).toMatchObject({
      status: 'EXISTING',
      name: 'Passageiro 1',
      lastEvent: { id: eventId, title: 'Congresso Congresso Regional', startDate: '2999-07-01' },
    });
  });

  it('não deve repetir RG nem poltrona em importações simultâneas da mesma lista por duas congregações', async () => {
    const [day] = dayIds as [string];
    await createBus(day, 46);
    const rows = buildRows(30);

    const responses = await runWhileEventLocked(
      [congregationIds.alfa, congregationIds.beta].map(
        (id) => () =>
          importRows(rows, id, [day]).then(({ status, body }) => ({ status, body: body as PassengerImportResponse })),
      ),
    );

    expect(responses.map(({ status }) => status)).toEqual([201, 201]);
    expect(responses.map(({ body }) => body.enrolledCount).sort()).toEqual([0, 30]);
    await expect(repeatedRgHashes()).resolves.toEqual([]);
    await expect(ctx.prisma.eventPassengerDay.count({ where: { busId: { not: null } } })).resolves.toBe(30);
  });

  it('não deve repetir poltrona nem RG com inscrição individual simultânea na mesma congregação', async () => {
    const [day] = dayIds as [string];
    await createBus(day, 10);
    const rows = buildRows(10);

    const statuses = await runWhileEventLocked([
      () => importRows(rows, congregationIds.alfa, [day]).then(({ status }) => status),
      () => enrollOne(rows[0]!, congregationIds.alfa, [day]),
      () => enrollOne({ line: 0, name: 'Avulso', rg: '999999999' }, congregationIds.alfa, [day]),
    ]);

    expect(statuses).toEqual([201, 409, 201]);
    await expect(ctx.prisma.eventPassenger.count()).resolves.toBe(11);
    await expect(repeatedRgHashes()).resolves.toEqual([]);

    const seats = await ctx.prisma.eventPassengerDay.findMany({ where: { busId: { not: null } } });
    expect(new Set(seats.map(({ busId, seatNumber }) => `${busId}-${seatNumber}`)).size).toBe(10);
  });

  it('deve recusar com 409 a inscrição individual do RG que outra congregação importa ao mesmo tempo, em outro dia', async () => {
    const [first, second] = dayIds as [string, string];
    const rows = buildRows(3);

    const statuses = await runWhileEventLocked([
      () => importRows(rows, congregationIds.alfa, [first]).then(({ status }) => status),
      () => enrollOne(rows[0]!, congregationIds.beta, [second]),
    ]);

    expect(statuses).toEqual([201, 409]);
    await expect(ctx.prisma.eventPassenger.count()).resolves.toBe(3);
    await expect(repeatedRgHashes()).resolves.toEqual([]);
  });

  it('não deve repetir RG em inscrições individuais simultâneas de duas congregações em dias diferentes', async () => {
    const [first, second] = dayIds as [string, string];
    const [row] = buildRows(1) as [ImportRow];

    const statuses = await runWhileEventLocked([
      () => enrollOne(row, congregationIds.alfa, [first]),
      () => enrollOne(row, congregationIds.beta, [second]),
    ]);

    expect(statuses).toEqual([201, 409]);
    await expect(repeatedRgHashes()).resolves.toEqual([]);
  });

  it('não deve entrar em deadlock ao importar os mesmos RGs em ordem inversa em dois eventos', async () => {
    const other = await copyEvent('Outro', EventStatus.OPEN, '2999-08-01');
    const rows = buildRows(11);
    const importInto = (id: string, dayId: string, list: ImportRow[]): Promise<number> =>
      post(`/events/${id}/passenger-imports`, {
        rows: list,
        congregationId: congregationIds.alfa,
        dayIds: [dayId],
      }).then(({ status }) => status);

    // O cadastro pendente do RG do meio para as duas gravações com parte das linhas já inseridas. Na
    // ordem da planilha, cada uma teria os RGs que faltam à outra, e a liberação daria em deadlock.
    const middleHash = ctx.app.get(EncryptionService).hash(rows[5]!.rg);
    const statuses = await runWhileHolding(
      (tx) =>
        tx.passenger.create({
          data: { name: 'Avulso', rgEncrypted: 'x', rgHash: middleHash, congregationId: congregationIds.alfa },
        }),
      [() => importInto(eventId, dayIds[0]!, rows), () => importInto(other.id, other.dayId, [...rows].reverse())],
    );

    expect(statuses).toEqual([201, 201]);
    await expect(ctx.prisma.passenger.count()).resolves.toBe(11);
    await expect(ctx.prisma.eventPassenger.count()).resolves.toBe(22);
  });

  it('deve recusar a importação da congregação que finalizou a lista enquanto ela esperava a trava', async () => {
    const accessToken = await loginAsAlfa();
    const finalize = (): Promise<number> =>
      request(ctx.app.getHttpServer())
        .patch(`/events/${eventId}/congregation-statuses/${congregationIds.alfa}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ status: 'FINALIZED' })
        .then(({ status }) => status);

    const statuses = await runWhileEventLocked([
      finalize,
      () =>
        post(`/events/${eventId}/passenger-imports`, { rows: buildRows(2), dayIds }, accessToken).then(
          ({ status }) => status,
        ),
    ]);

    expect(statuses).toEqual([200, 422]);
    await expect(ctx.prisma.passenger.count()).resolves.toBe(0);
    // O circuito continua podendo importar para a lista finalizada.
    await importRows(buildRows(2)).expect(201);
  });

  it('deve inscrever todos sem vaga suficiente, sentando pela ordem da planilha e informando a falta por dia', async () => {
    const [first, second, third] = dayIds as [string, string, string];
    await createBus(first, 2);
    await createBus(second, 5);

    const response = await importRows(buildRows(5)).expect(201);

    expect(response.body).toMatchObject({
      enrolledCount: 5,
      days: [
        { eventDayId: first, withoutSeatCount: 3 },
        { eventDayId: second, withoutSeatCount: 0 },
        { eventDayId: third, withoutSeatCount: 5 },
      ],
    });
    const seated = await ctx.prisma.eventPassengerDay.findMany({
      where: { eventDayId: second },
      orderBy: { seatNumber: 'asc' },
      include: { eventPassenger: { include: { passenger: true } } },
    });
    expect(seated.map(({ eventPassenger }) => eventPassenger.passenger.name)).toEqual(
      buildRows(5).map(({ name }) => name),
    );
  });

  it('não deve deixar ninguém inscrito quando a transação falha no meio', async () => {
    jest.spyOn(ctx.app.get(SeatAllocationService), 'fillFreeSeats').mockRejectedValue(new Error('falha simulada'));

    await importRows(buildRows(10)).expect(500);

    await expect(
      Promise.all([
        ctx.prisma.passenger.count(),
        ctx.prisma.eventPassenger.count(),
        ctx.prisma.eventPassengerDay.count(),
        ctx.prisma.auditLog.count({ where: { entity: { in: ['Passenger', 'EventPassenger'] } } }),
      ]),
    ).resolves.toEqual([0, 0, 0, 0]);
  });

  it('não deve gravar RG na auditoria', async () => {
    await createBus(dayIds[0]!, 46);
    const rows = buildRows(3);
    await importRows(rows).expect(201);

    const logs = await ctx.prisma.auditLog.findMany();
    const { rgHash, rgEncrypted } = await ctx.prisma.passenger.findFirstOrThrow();
    const content = JSON.stringify(logs);

    expect(logs.filter(({ entity }) => entity === 'EventPassenger')).toHaveLength(3);
    [...rows.map(({ rg }) => rg), rgHash, rgEncrypted].forEach((secret) => expect(content).not.toContain(secret));
  });

  it('deve importar 500 linhas em 3 dias bem abaixo do limite da transação', async () => {
    await Promise.all(dayIds.flatMap((dayId) => [1, 2, 3, 4, 5].map((number) => createBus(dayId, 46, number))));
    const startTransaction = ctx.prisma.$transaction.bind(ctx.prisma) as (...args: unknown[]) => Promise<unknown>;
    const durations: number[] = [];
    jest.spyOn(ctx.prisma, '$transaction').mockImplementation(async (...args: unknown[]) => {
      const start = performance.now();
      const result = await startTransaction(...args);
      durations.push(performance.now() - start);

      return result;
    });

    const { body } = await importRows(buildRows(500)).expect(201);

    expect(body).toMatchObject({
      enrolledCount: 500,
      days: dayIds.map((eventDayId) => ({ eventDayId, withoutSeatCount: 270 })),
    });
    expect(durations).toHaveLength(1);
    process.stdout.write(`Transação de 500 linhas em 3 dias: ${Math.round(durations[0]!)} ms (limite 15000 ms)\n`);
    expect(durations[0]).toBeLessThan(15000);
  });
});
