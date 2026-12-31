import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { mockDeep, mockReset } from 'jest-mock-extended';
import request from 'supertest';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { createHttpContractApp } from '../common/http-testing/create-http-contract-app';
import type { PrismaClient } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { BusesController } from './buses.controller';
import { BusesService } from './buses.service';
import { SeatAllocationService } from './seat-allocation.service';

const JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
const CIRCUIT_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const DAY_1 = '33333333-3333-4333-8333-333333333333';
const DAY_2 = '44444444-4444-4444-8444-444444444444';
const DAY_WITH_LETTERS = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
const VALID_BODY = { eventDayIds: [DAY_1], quantity: 1 };

describe('POST /events/:eventId/buses — contrato HTTP', () => {
  let app: NestFastifyApplication;
  const prismaMock = mockDeep<PrismaClient>();
  const jwtService = new JwtService({ secret: JWT_SECRET });

  beforeAll(async () => {
    app = await createHttpContractApp({
      controllers: [BusesController],
      providers: [
        BusesService,
        SeatAllocationService,
        AuditRecorder,
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: JwtService, useValue: jwtService },
        { provide: ConfigService, useValue: { get: () => JWT_SECRET } },
        // Mesma ordem do AppModule: sessão antes do papel.
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    mockReset(prismaMock);
    prismaMock.$transaction.mockImplementation((callback: unknown) =>
      (callback as (tx: unknown) => Promise<unknown>)(prismaMock),
    );
    prismaMock.user.findUnique.mockResolvedValue({ isActive: true, sessionVersion: 0 } as never);
    prismaMock.event.findUnique.mockResolvedValue({ circuitId: CIRCUIT_ID, status: 'OPEN' } as never);
    prismaMock.eventDay.findMany.mockResolvedValue([{ id: DAY_1, status: 'ACTIVE' }] as never);
    prismaMock.$queryRaw.mockResolvedValue([]);
    (prismaMock.bus.groupBy as unknown as jest.Mock).mockResolvedValue([]);
    prismaMock.bus.createManyAndReturn.mockImplementation(((args: { data: Record<string, unknown>[] }) =>
      Promise.resolve(args.data.map((bus) => ({ ...bus, id: 'bus-1', createdAt: new Date() })))) as never);
  });

  function post(
    body: Record<string, unknown>,
    { role = 'CIRCUIT_COORDINATOR', circuitId = CIRCUIT_ID, eventId = EVENT_ID } = {},
  ): request.Test {
    const token = jwtService.sign({ sub: 'user-1', email: 'coord@suoac.test', role, circuitId, congregationId: null });

    return request(app.getHttpServer())
      .post(`/events/${eventId}/buses`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  }

  it.each(['CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT'])(
    'deve responder 201 só com os campos do contrato para %s',
    async (role) => {
      const response = await post({ ...VALID_BODY, label: '  ABC-1234  ' }, { role }).expect(201);

      expect(response.body).toEqual([{ id: 'bus-1', eventDayId: DAY_1, number: 1, capacity: 46, label: 'ABC-1234' }]);
    },
  );

  it.each([{ label: '   ' }, { label: null }, {}])('deve responder label null para %j', async (extra) => {
    const response = await post({ ...VALID_BODY, ...extra }).expect(201);

    expect(response.body).toEqual([expect.objectContaining({ label: null })]);
  });

  it('deve aceitar 50 ônibus no mesmo dia, para um circuito com um ônibus por congregação', async () => {
    const response = await post({ ...VALID_BODY, quantity: 50 }).expect(201);

    expect(response.body).toHaveLength(50);
  });

  it.each([
    ['eventDayIds', { quantity: 1 }],
    ['eventDayIds', { ...VALID_BODY, eventDayIds: [] }],
    ['eventDayIds', { ...VALID_BODY, eventDayIds: [DAY_1, DAY_1] }],
    ['eventDayIds', { ...VALID_BODY, eventDayIds: [DAY_WITH_LETTERS, DAY_WITH_LETTERS.toUpperCase()] }],
    ['eventDayIds', { ...VALID_BODY, eventDayIds: ['nao-e-uuid'] }],
    ['quantity', { eventDayIds: [DAY_1] }],
    ['quantity', { ...VALID_BODY, quantity: 0 }],
    ['quantity', { ...VALID_BODY, quantity: 51 }],
    ['quantity', { ...VALID_BODY, quantity: 1.5 }],
    ['label', { ...VALID_BODY, label: 'a'.repeat(101) }],
    ['label', { ...VALID_BODY, label: 123 }],
    ['label', { ...VALID_BODY, label: 0 }],
  ])('deve responder 400 apontando %s para %j', async (field, body) => {
    const response = await post(body).expect(400);

    expect(response.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      fields: expect.arrayContaining([expect.objectContaining({ field })]) as unknown,
    });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('deve responder 400 quando o id do evento não é UUID', async () => {
    const response = await post(VALID_BODY, { eventId: 'nao-e-uuid' }).expect(400);

    expect(response.body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
  });

  it('deve responder 400 com field quando um dia não é do evento', async () => {
    const response = await post({ eventDayIds: [DAY_1, DAY_2], quantity: 1 }).expect(400);

    expect(response.body).toEqual({
      statusCode: 400,
      message: 'Um ou mais dias não pertencem a este evento',
      error: 'Bad Request',
      field: 'eventDayIds',
    });
  });

  it('deve responder 401 sem sessão', async () => {
    const response = await request(app.getHttpServer()).post(`/events/${EVENT_ID}/buses`).send(VALID_BODY).expect(401);

    expect(response.body).toEqual({
      statusCode: 401,
      message: 'Token de autenticacao ausente',
      error: 'Unauthorized',
    });
  });

  it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'])('deve responder 403 para %s', async (role) => {
    const response = await post(VALID_BODY, { role }).expect(403);

    expect(response.body).toMatchObject({ statusCode: 403, error: 'Forbidden' });
    expect(prismaMock.event.findUnique).not.toHaveBeenCalled();
  });

  it('deve responder 403 quando o evento é de outro circuito', async () => {
    const response = await post(VALID_BODY, { circuitId: '99999999-9999-4999-8999-999999999999' }).expect(403);

    expect(response.body).toMatchObject({ statusCode: 403, error: 'Forbidden' });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('deve responder 404 quando o evento não existe', async () => {
    prismaMock.event.findUnique.mockResolvedValue(null);

    const response = await post(VALID_BODY).expect(404);

    expect(response.body).toEqual({ statusCode: 404, message: 'Evento não encontrado', error: 'Not Found' });
  });

  it.each(['FINISHED', 'CANCELLED'])('deve responder 409 com code quando o evento está em %s', async (status) => {
    prismaMock.event.findUnique.mockResolvedValue({ circuitId: CIRCUIT_ID, status } as never);

    const response = await post(VALID_BODY).expect(409);

    expect(response.body).toEqual({
      statusCode: 409,
      message: 'Não é possível cadastrar ônibus em um evento finalizado ou cancelado',
      error: 'Conflict',
      code: 'EVENT_STATUS_INVALID',
    });
  });

  it('deve responder 409 com code quando o dia está cancelado', async () => {
    prismaMock.eventDay.findMany.mockResolvedValue([{ id: DAY_1, status: 'CANCELLED' }] as never);

    const response = await post(VALID_BODY).expect(409);

    expect(response.body).toEqual({
      statusCode: 409,
      message: 'Não é possível cadastrar ônibus em um dia cancelado',
      error: 'Conflict',
      code: 'EVENT_DAY_CANCELLED',
    });
  });
});
