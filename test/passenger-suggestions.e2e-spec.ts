import request from 'supertest';
import { EncryptionService } from '../src/common/encryption/encryption.service';
import type { PassengerSuggestionResponse } from '../src/event-passengers/interfaces/passenger-suggestion-response.interface';
import { EventStatus, EventType, UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const PASSWORD = 'SenhaForte@123';

/** O que só o banco prova: acentos, ordenação, RG em outra congregação e escolha do último evento. */
describe('Sugestões de passageiros (e2e)', () => {
  let ctx: TestAppContext;
  let circuitId: string;
  let centralId: string;
  let northId: string;
  let userId: string;
  let currentEventId: string;
  let circuitToken: string;
  let centralToken: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await truncateAllTables(ctx.prisma);

    const circuit = await ctx.prisma.circuit.create({ data: { name: 'Circuito A', city: 'São Paulo', state: 'SP' } });
    circuitId = circuit.id;
    centralId = await createCongregation('CENTRAL', circuitId);
    northId = await createCongregation('NORTE', circuitId);

    const circuitUser = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId,
      email: 'circuito@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });
    await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId,
      congregationId: centralId,
      email: 'central@suoac.test',
      password: PASSWORD,
      role: UserRole.CONGREGATION_COORDINATOR,
    });
    userId = circuitUser.id;
    currentEventId = await createEvent('Atual', ['2026-12-05']);
    circuitToken = (await loginAs(ctx.app, 'circuito@suoac.test', PASSWORD)).accessToken;
    centralToken = (await loginAs(ctx.app, 'central@suoac.test', PASSWORD)).accessToken;
  });

  async function createCongregation(code: string, ownerCircuitId: string): Promise<string> {
    const { id } = await ctx.prisma.congregation.create({ data: { code, name: code, circuitId: ownerCircuitId } });
    return id;
  }

  async function createEvent(title: string, dates: string[], status: EventStatus = EventStatus.OPEN): Promise<string> {
    const { id } = await ctx.prisma.event.create({
      data: {
        title,
        type: EventType.REGIONAL_CONVENTION,
        ticketPrice: 40,
        status,
        registrationDeadline: new Date('2030-01-01'),
        paymentDeadline: new Date('2030-01-01'),
        venue: 'Salão',
        circuitId,
        createdById: userId,
        eventDays: {
          create: dates.map((date, index) => ({
            dayNumber: index + 1,
            date: new Date(date),
            label: `Dia ${index + 1}`,
            departureTime: '06:00',
            returnTime: '18:00',
          })),
        },
      },
    });
    return id;
  }

  async function createPassenger(name: string, rg: string, congregationId: string): Promise<string> {
    const encryption = ctx.app.get(EncryptionService);
    const { id } = await ctx.prisma.passenger.create({
      data: { name, rgEncrypted: encryption.encrypt(rg), rgHash: encryption.hash(rg), congregationId },
    });
    return id;
  }

  async function enroll(passengerId: string, eventId: string, congregationId: string): Promise<void> {
    await ctx.prisma.eventPassenger.create({
      data: { eventId, passengerId, congregationId, registeredById: userId, totalAmount: 40 },
    });
  }

  async function suggest(query: object, token = circuitToken): Promise<PassengerSuggestionResponse[]> {
    const response = await request(ctx.app.getHttpServer())
      .get(`/events/${currentEventId}/passenger-suggestions`)
      .query(query)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    return response.body as PassengerSuggestionResponse[];
  }

  it.each(['jose', 'JOSÉ', 'jose\u0301'])('deve encontrar "José" e "JOSÉ" buscando "%s"', async (q) => {
    await createPassenger('José Silva', '111111111', centralId);
    await createPassenger('JOSÉ ALVES', '222222222', centralId);
    await createPassenger('Ana Souza', '333333333', centralId);

    expect((await suggest({ q })).map(({ name }) => name)).toEqual(['JOSÉ ALVES', 'José Silva']);
  });

  it.each(['joao', 'joão', 'joa\u0303o'])(
    'deve encontrar o nome gravado com acento separado buscando "%s"',
    async (q) => {
      const decomposedName = 'Joa\u0303o Silva';
      await createPassenger(decomposedName, '111111111', centralId);

      expect((await suggest({ q })).map(({ name }) => name)).toEqual([decomposedName]);
    },
  );

  it.each(['1.2.34', '123-4', '1234'])('deve encontrar pelo RG curto "%s" o cadastro feito com "1.2.34"', async (q) => {
    await request(ctx.app.getHttpServer())
      .post(`/congregations/${centralId}/passengers`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .send({ name: 'José Silva', rg: '1.2.34' })
      .expect(201);

    expect(await suggest({ q })).toMatchObject([{ name: 'José Silva', rg: '1234' }]);
  });

  it('deve manter a busca por nome quando o termo também pode ser um RG curto', async () => {
    await createPassenger('Ana 1234', '111111111', centralId);
    await createPassenger('José Silva', '1234', centralId);

    expect((await suggest({ q: '1234' })).map(({ name }) => name)).toEqual(['José Silva', 'Ana 1234']);
  });

  it('deve tratar % e _ como texto', async () => {
    await createPassenger('José Silva', '111111111', centralId);

    expect(await suggest({ q: '%_' })).toEqual([]);
  });

  it('deve ordenar por prefixo, depois quem contém o texto, com os inscritos por último', async () => {
    const enrolledId = await createPassenger('Ana Alves', '111111111', centralId);
    await createPassenger('Mariana Dias', '222222222', centralId);
    await createPassenger('Ana Souza', '333333333', centralId);
    await createPassenger('Ana Lima', '444444444', centralId);
    await enroll(enrolledId, currentEventId, centralId);

    const all = await suggest({ q: 'ana' });
    expect(all.map(({ name }) => name)).toEqual(['Ana Lima', 'Ana Souza', 'Mariana Dias', 'Ana Alves']);
    expect(all.map(({ alreadyEnrolled }) => alreadyEnrolled)).toEqual([false, false, false, true]);
    expect(await suggest({ q: 'ana', limit: 2 })).toHaveLength(2);
  });

  it.each(['12.345.678-x', '12345678X'])('deve encontrar o cadastro pelo RG "%s"', async (q) => {
    await createPassenger('José Silva', '12345678X', centralId);

    expect(await suggest({ q })).toMatchObject([{ name: 'José Silva', rg: '12345678X', congregationName: 'CENTRAL' }]);
  });

  it('deve marcar o inscrito por outra congregação sem revelá-la ao papel de congregação', async () => {
    const centralPassengerId = await createPassenger('José Silva', '12345678X', centralId);
    const northPassengerId = await createPassenger('José Silva', '12345678X', northId);
    await enroll(northPassengerId, currentEventId, northId);

    expect(await suggest({ q: 'jose' }, centralToken)).toEqual([
      {
        passengerId: centralPassengerId,
        name: 'José Silva',
        rg: '12345678X',
        phone: null,
        congregationId: centralId,
        lastEvent: null,
        alreadyEnrolled: true,
      },
    ]);
  });

  it('não deve trazer cadastro de outro circuito', async () => {
    const other = await ctx.prisma.circuit.create({ data: { name: 'Circuito B', city: 'Campinas', state: 'SP' } });
    await createPassenger('José Silva', '111111111', await createCongregation('FORA', other.id));

    expect(await suggest({ q: 'jose' })).toEqual([]);
  });

  it('deve trazer o último evento pelo primeiro dia, ignorando o atual e os cancelados', async () => {
    const passengerId = await createPassenger('José Silva', '111111111', centralId);
    const olderId = await createEvent('Antigo', ['2025-07-10', '2025-07-11'], EventStatus.FINISHED);
    const latestId = await createEvent('Recente', ['2026-07-11', '2026-07-10'], EventStatus.FINISHED);
    const cancelledId = await createEvent('Cancelado', ['2026-09-01'], EventStatus.CANCELLED);
    await enroll(passengerId, latestId, centralId);
    await enroll(passengerId, olderId, centralId);
    await enroll(passengerId, cancelledId, centralId);
    await enroll(passengerId, currentEventId, centralId);

    const [suggestion] = await suggest({ q: 'jose' });

    expect(suggestion?.lastEvent).toEqual({ id: latestId, title: 'Congresso Recente', startDate: '2026-07-10' });
  });
});
