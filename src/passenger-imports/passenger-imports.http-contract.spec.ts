import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { mockDeep, mockReset } from 'jest-mock-extended';
import request from 'supertest';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { SeatAllocationService } from '../buses/seat-allocation.service';
import { EncryptionService } from '../common/encryption/encryption.service';
import { createHttpContractApp } from '../common/http-testing/create-http-contract-app';
import { CongregationEventStatusService } from '../congregation-event-status/congregation-event-status.service';
import type { PrismaClient } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PassengerImportsController } from './passenger-imports.controller';
import { PassengerImportsService } from './passenger-imports.service';

const JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
const CIRCUIT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CIRCUIT_ID = '99999999-9999-4999-8999-999999999999';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const DAY_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_DAY_ID = '44444444-4444-4444-8444-444444444444';
const CONGREGATION_ID = '55555555-5555-4555-8555-555555555555';
const OTHER_CONGREGATION_ID = '66666666-6666-4666-8666-666666666666';
const CONFIRM = `/events/${EVENT_ID}/passenger-imports`;
const PREVIEW = `${CONFIRM}/preview`;
const ROWS = [{ line: 2, name: 'Ana Lima', rg: '12.345.678-9' }];
const CONFIG: Record<string, string> = {
  JWT_SECRET,
  ENCRYPTION_KEY: 'a'.repeat(64),
  RG_HASH_KEY: 'b'.repeat(64),
};

describe('POST /events/:eventId/passenger-imports — contrato HTTP', () => {
  let app: NestFastifyApplication;
  const prismaMock = mockDeep<PrismaClient>();
  const jwtService = new JwtService({ secret: JWT_SECRET });
  const configService = { get: (key: string) => CONFIG[key], getOrThrow: (key: string) => CONFIG[key] };

  beforeAll(async () => {
    app = await createHttpContractApp({
      controllers: [PassengerImportsController],
      providers: [
        PassengerImportsService,
        SeatAllocationService,
        CongregationEventStatusService,
        AuditRecorder,
        EncryptionService,
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: ConfigService, useValue: configService },
        { provide: JwtService, useValue: jwtService },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  function mockEvent(overrides: object = {}): void {
    prismaMock.event.findUnique.mockResolvedValue({
      id: EVENT_ID,
      circuitId: CIRCUIT_ID,
      status: 'OPEN',
      ticketPrice: 40,
      allCongregations: true,
      participatingCongregations: [],
      registrationDeadline: new Date('2999-01-01'),
      eventDays: [
        { id: DAY_ID, status: 'ACTIVE' },
        { id: OTHER_DAY_ID, status: 'CANCELLED' },
      ],
      ...overrides,
    } as never);
  }

  beforeEach(() => {
    mockReset(prismaMock);
    prismaMock.$transaction.mockImplementation((callback: unknown) =>
      (callback as (tx: unknown) => Promise<unknown>)(prismaMock),
    );
    prismaMock.user.findUnique.mockResolvedValue({ isActive: true, sessionVersion: 0 } as never);
    mockEvent();
    prismaMock.congregation.findFirst.mockResolvedValue({ circuitId: CIRCUIT_ID } as never);
    prismaMock.congregation.findMany.mockResolvedValue([{ id: CONGREGATION_ID }] as never);
    prismaMock.congregationEventStatus.findUnique.mockResolvedValue(null);
    prismaMock.eventPassenger.findMany.mockResolvedValue([]);
    prismaMock.passenger.findMany.mockResolvedValue([]);
    prismaMock.passenger.createManyAndReturn.mockImplementation(((args: { data: { rgHash: string }[] }) =>
      Promise.resolve(args.data.map(({ rgHash }) => ({ id: 'p-1', rgHash })))) as never);
    prismaMock.eventPassenger.createManyAndReturn.mockImplementation(((args: { data: unknown[] }) =>
      Promise.resolve(args.data)) as never);
    prismaMock.$queryRaw.mockResolvedValue([]);
    prismaMock.eventPassengerDay.findMany.mockResolvedValue([{ eventDayId: DAY_ID }] as never);
  });

  function post(
    path: string,
    body: object,
    { role = 'CONGREGATION_COORDINATOR', circuitId = CIRCUIT_ID, congregationIds = [CONGREGATION_ID] } = {},
  ): request.Test {
    const token = jwtService.sign({
      sub: 'user-1',
      email: 'coord@suoac.test',
      role,
      circuitId,
      congregationId: congregationIds[0] ?? null,
      congregationIds,
    });

    return request(app.getHttpServer()).post(path).set('Authorization', `Bearer ${token}`).send(body);
  }

  it('deve responder 200 na conferência, sem devolver o RG', async () => {
    const response = await post(PREVIEW, { rows: ROWS }).expect(200);

    expect(response.body).toEqual({
      congregationId: CONGREGATION_ID,
      totalRows: 1,
      countByStatus: {
        INVALID_NAME: 0,
        INVALID_RG: 0,
        DUPLICATED_IN_FILE: 0,
        ALREADY_ENROLLED: 0,
        EXISTING: 0,
        NEW: 1,
      },
      rows: [
        {
          line: 2,
          status: 'NEW',
          name: 'Ana Lima',
          passengerId: null,
          lastEvent: null,
          enrolledCongregation: null,
        },
      ],
    });
  });

  it('deve responder 200 na conferência mesmo com linhas problemáticas', async () => {
    const response = await post(PREVIEW, { rows: [{ line: 2, name: '', rg: '' }] }).expect(200);

    expect(response.body).toMatchObject({ rows: [{ line: 2, status: 'INVALID_NAME' }] });
  });

  it('deve responder 201 na confirmação, com quem ficou sem poltrona por dia', async () => {
    const response = await post(CONFIRM, { rows: ROWS, dayIds: [DAY_ID] }).expect(201);

    expect(response.body).toEqual({
      congregationId: CONGREGATION_ID,
      enrolledCount: 1,
      createdPassengerCount: 1,
      alreadyEnrolledCount: 0,
      days: [{ eventDayId: DAY_ID, withoutSeatCount: 1 }],
    });
  });

  it('deve responder 409 na confirmação quando um cadastro some no meio da importação', async () => {
    prismaMock.passenger.createManyAndReturn.mockReset().mockResolvedValue([]);

    const response = await post(CONFIRM, { rows: ROWS, dayIds: [DAY_ID] }).expect(409);

    expect(response.body).toEqual({
      statusCode: 409,
      message: 'Um cadastro da lista mudou durante a importação. Envie a lista de novo',
      error: 'Conflict',
    });
  });

  describe.each([
    ['conferência', PREVIEW, {}],
    ['confirmação', CONFIRM, { dayIds: [DAY_ID] }],
  ])('erros comuns — %s', (_name, path, extra) => {
    it.each([
      ['vazia', []],
      ['com mais de 500 linhas', Array.from({ length: 501 }, (_, index) => ({ ...ROWS[0], line: index + 1 }))],
    ])('deve responder 400 para a lista %s', async (_case, rows) => {
      const response = await post(path, { rows, ...extra }).expect(400);
      const message = rows.length === 0 ? 'Envie ao menos uma linha' : 'A lista pode ter no máximo 500 linhas';

      expect(response.body).toEqual({
        statusCode: 400,
        message: [message],
        error: 'Bad Request',
        fields: [{ field: 'rows', message }],
      });
    });

    it.each([
      ['lista vazia', []],
      ['lista com uma linha', [ROWS[0]]],
      ['texto', 'Ana Lima'],
      ['número', 1],
      ['nulo', null],
    ])('deve responder 400 quando a linha é %s em vez de objeto', async (_case, row) => {
      const response = await post(path, { rows: [row], ...extra }).expect(400);
      const message = 'Cada linha precisa ser um objeto com line, name e rg';

      expect(response.body).toMatchObject({
        statusCode: 400,
        message: expect.arrayContaining([message]) as unknown,
        error: 'Bad Request',
        fields: expect.arrayContaining([{ field: 'rows', message }]) as unknown,
      });
      expect(prismaMock.event.findUnique).not.toHaveBeenCalled();
    });

    it('deve responder 400 para coluna que não é da lista', async () => {
      const rows = [{ ...ROWS[0], phone: '11999999999' }];
      const response = await post(path, { rows, ...extra }).expect(400);

      expect(response.body).toMatchObject({ fields: [{ field: 'rows.0.phone' }] });
    });

    it('deve responder 400 quando o evento não é UUID', async () => {
      const response = await post(path.replace(EVENT_ID, 'x'), { rows: ROWS, ...extra }).expect(400);

      expect(response.body).toEqual({
        statusCode: 400,
        message: 'Validation failed (uuid is expected)',
        error: 'Bad Request',
      });
    });

    it('deve responder 401 sem sessão', async () => {
      const response = await request(app.getHttpServer())
        .post(path)
        .send({ rows: ROWS, ...extra })
        .expect(401);

      expect(response.body).toEqual({
        statusCode: 401,
        message: 'Token de autenticacao ausente',
        error: 'Unauthorized',
      });
    });

    it('deve responder 403 para evento de outro circuito', async () => {
      const response = await post(path, { rows: ROWS, ...extra }, { circuitId: OTHER_CIRCUIT_ID }).expect(403);

      expect(response.body).toEqual({
        statusCode: 403,
        message: 'Sem permissão para acessar recursos de outro circuito',
        error: 'Forbidden',
      });
    });

    it('deve responder 403 para congregação de outro usuário', async () => {
      const body = { rows: ROWS, ...extra, congregationId: OTHER_CONGREGATION_ID };
      const response = await post(path, body).expect(403);

      expect(response.body).toEqual({
        statusCode: 403,
        message: 'Sem permissão para operar passageiros de outra congregação',
        error: 'Forbidden',
      });
    });

    it('deve responder 403 para usuário de congregação sem vínculo', async () => {
      const response = await post(path, { rows: ROWS, ...extra }, { congregationIds: [] }).expect(403);

      expect(response.body).toEqual({
        statusCode: 403,
        message: 'Usuário de congregação sem congregação vinculada',
        error: 'Forbidden',
      });
    });

    it.each([
      ['o evento', 'Evento não encontrado', () => prismaMock.event.findUnique.mockResolvedValue(null)],
      ['a congregação', 'Congregação não encontrada', () => prismaMock.congregation.findFirst.mockResolvedValue(null)],
    ])('deve responder 404 quando não existe %s', async (_resource, message, removeResource) => {
      removeResource();

      const response = await post(path, { rows: ROWS, ...extra, congregationId: CONGREGATION_ID }).expect(404);

      expect(response.body).toEqual({ statusCode: 404, message, error: 'Not Found' });
    });

    it('deve responder 422 quando o circuito não informa a congregação', async () => {
      const response = await post(path, { rows: ROWS, ...extra }, { role: 'CIRCUIT_COORDINATOR' }).expect(422);

      expect(response.body).toEqual({
        statusCode: 422,
        message: 'Informe a congregação da lista',
        error: 'Unprocessable Entity',
        field: 'congregationId',
      });
    });

    it('deve responder 422 quando a congregação não participa do evento', async () => {
      mockEvent({ allCongregations: false });

      const response = await post(path, { rows: ROWS, ...extra }).expect(422);

      expect(response.body).toEqual({
        statusCode: 422,
        message: 'Esta congregação não participa deste evento',
        error: 'Unprocessable Entity',
        code: 'CONGREGATION_NOT_PARTICIPATING',
      });
    });

    it.each([
      [
        'o evento não está aberto',
        'Operação permitida apenas para eventos com status OPEN. Status atual: CLOSED',
        () => mockEvent({ status: 'CLOSED' }),
      ],
      [
        'o prazo de inscrição passou',
        'O prazo de inscrição expirou',
        () => mockEvent({ registrationDeadline: new Date('2020-01-01') }),
      ],
      [
        'a lista já foi finalizada',
        'A lista desta congregação já foi finalizada. Não é possível alterar inscrições',
        () => prismaMock.congregationEventStatus.findUnique.mockResolvedValue({ status: 'FINALIZED' } as never),
      ],
    ])('deve responder 422 quando %s', async (_case, message, arrange) => {
      arrange();

      const response = await post(path, { rows: ROWS, ...extra }).expect(422);

      expect(response.body).toEqual({ statusCode: 422, message, error: 'Unprocessable Entity' });
    });
  });

  it('deve responder 400 na confirmação sem dayIds', async () => {
    const response = await post(CONFIRM, { rows: ROWS }).expect(400);

    expect(response.body).toMatchObject({
      statusCode: 400,
      fields: expect.arrayContaining([expect.objectContaining({ field: 'dayIds' })]) as unknown,
    });
  });

  it.each([
    ['sem dias', [], 'Escolha ao menos um dia do evento'],
    ['com dia cancelado', [OTHER_DAY_ID], `Dia inválido ou cancelado: ${OTHER_DAY_ID}`],
    ['com dia de outro evento', [DAY_ID, CIRCUIT_ID], `Dia inválido ou cancelado: ${CIRCUIT_ID}`],
  ])('deve responder 422 na confirmação %s', async (_case, dayIds, message) => {
    const response = await post(CONFIRM, { rows: ROWS, dayIds }).expect(422);

    expect(response.body).toEqual({ statusCode: 422, message, error: 'Unprocessable Entity', field: 'dayIds' });
  });

  it('deve responder 422 com a lista de linhas problemáticas, sem RG', async () => {
    const rows = [
      { line: 2, name: 'A', rg: '123456789' },
      { line: 3, name: 'Bia', rg: 'sem rg' },
      { line: 4, name: 'Caio', rg: '12.345.678-9' },
      { line: 5, name: 'Davi', rg: '123456789' },
    ];

    const response = await post(CONFIRM, { rows, dayIds: [DAY_ID] }).expect(422);

    expect(response.body).toEqual({
      statusCode: 422,
      message: 'A lista tem linhas com problema. Corrija-as e envie de novo',
      error: 'Unprocessable Entity',
      code: 'PASSENGER_IMPORT_INVALID_ROWS',
      invalidRows: [
        { line: 2, status: 'INVALID_NAME' },
        { line: 3, status: 'INVALID_RG' },
        { line: 5, status: 'DUPLICATED_IN_FILE' },
      ],
    });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});
