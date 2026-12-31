import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { mockDeep, mockReset } from 'jest-mock-extended';
import request from 'supertest';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { SeatAllocationService } from '../buses/seat-allocation.service';
import { SeatReassignmentService } from '../buses/seat-reassignment.service';
import { createHttpContractApp } from '../common/http-testing/create-http-contract-app';
import type { PrismaClient } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EventPassengersController } from './event-passengers.controller';
import { EventPassengersService } from './event-passengers.service';

const JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
const CIRCUIT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CIRCUIT_ID = '99999999-9999-4999-8999-999999999999';
const ENROLLMENT_ID = '22222222-2222-4222-8222-222222222222';
const DAY_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_DAY_ID = '44444444-4444-4444-8444-444444444444';
const BUS_ID = '55555555-5555-4555-8555-555555555555';
const PATH = `/event-passengers/${ENROLLMENT_ID}/days/${DAY_ID}/seat`;
const BODY = { busId: BUS_ID, seatNumber: 12 };

describe('PATCH /event-passengers/:id/days/:eventDayId/seat — contrato HTTP', () => {
  let app: NestFastifyApplication;
  const prismaMock = mockDeep<PrismaClient>();
  const jwtService = new JwtService({ secret: JWT_SECRET });

  beforeAll(async () => {
    app = await createHttpContractApp({
      controllers: [EventPassengersController],
      providers: [
        SeatReassignmentService,
        SeatAllocationService,
        AuditRecorder,
        { provide: EventPassengersService, useValue: {} },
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

  function mockPassengerDay({
    eventStatus = 'OPEN',
    dayStatus = 'ACTIVE',
    occupant = null as object | null,
  } = {}): void {
    prismaMock.eventPassengerDay.findUnique
      .mockReset()
      .mockResolvedValueOnce({
        id: 'epd-1',
        busId: BUS_ID,
        seatNumber: 7,
        eventDay: { status: dayStatus, event: { status: eventStatus } },
      } as never)
      .mockResolvedValueOnce(occupant as never);
  }

  function mockBus(eventDayId = DAY_ID): void {
    prismaMock.bus.findUnique.mockResolvedValue({ id: BUS_ID, number: 3, capacity: 46, eventDayId } as never);
  }

  beforeEach(() => {
    mockReset(prismaMock);
    prismaMock.$transaction.mockImplementation((callback: unknown) =>
      (callback as (tx: unknown) => Promise<unknown>)(prismaMock),
    );
    prismaMock.user.findUnique.mockResolvedValue({ isActive: true, sessionVersion: 0 } as never);
    prismaMock.eventPassenger.findUnique.mockResolvedValue({
      eventId: 'event-1',
      event: { circuitId: CIRCUIT_ID },
    } as never);
    mockPassengerDay();
    mockBus();
  });

  function patch(
    { role = 'CIRCUIT_COORDINATOR', circuitId = CIRCUIT_ID, path = PATH } = {},
    body: object = BODY,
  ): request.Test {
    const token = jwtService.sign({ sub: 'user-1', email: 'coord@suoac.test', role, circuitId, congregationId: null });

    return request(app.getHttpServer()).patch(path).set('Authorization', `Bearer ${token}`).send(body);
  }

  it.each(['CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT'])('deve responder 200 para %s', async (role) => {
    const response = await patch({ role }).expect(200);

    expect(response.body).toEqual({
      eventPassengerId: ENROLLMENT_ID,
      eventDayId: DAY_ID,
      busId: BUS_ID,
      busNumber: 3,
      seatNumber: 12,
    });
  });

  it('deve aceitar a troca com as inscrições encerradas', async () => {
    mockPassengerDay({ eventStatus: 'CLOSED' });

    await patch().expect(200);
  });

  it.each([
    ['busId', { busId: 'nao-e-uuid', seatNumber: 1 }],
    ['seatNumber', { busId: BUS_ID, seatNumber: 0 }],
    ['seatNumber', { busId: BUS_ID, seatNumber: 1.5 }],
    ['seatNumber', { busId: BUS_ID }],
  ])('deve responder 400 apontando %s para entrada inválida', async (field, body) => {
    const response = await patch({}, body).expect(400);

    expect(response.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      fields: expect.arrayContaining([expect.objectContaining({ field })]) as unknown,
    });
  });

  it.each([`/event-passengers/x/days/${DAY_ID}/seat`, `/event-passengers/${ENROLLMENT_ID}/days/x/seat`])(
    'deve responder 400 quando o id não é UUID (%s)',
    async (path) => {
      const response = await patch({ path }).expect(400);

      expect(response.body).toEqual({
        statusCode: 400,
        message: 'Validation failed (uuid is expected)',
        error: 'Bad Request',
      });
    },
  );

  it('deve responder 400 quando a poltrona passa da capacidade', async () => {
    const response = await patch({}, { busId: BUS_ID, seatNumber: 47 }).expect(400);

    expect(response.body).toEqual({
      statusCode: 400,
      message: 'Este ônibus tem 46 poltronas',
      error: 'Bad Request',
      field: 'seatNumber',
    });
  });

  it('deve responder 400 quando o ônibus é de outro dia', async () => {
    mockBus(OTHER_DAY_ID);

    const response = await patch().expect(400);

    expect(response.body).toEqual({
      statusCode: 400,
      message: 'O ônibus não é deste dia',
      error: 'Bad Request',
      field: 'busId',
    });
  });

  it('deve responder 401 sem sessão', async () => {
    const response = await request(app.getHttpServer()).patch(PATH).send(BODY).expect(401);

    expect(response.body).toEqual({
      statusCode: 401,
      message: 'Token de autenticacao ausente',
      error: 'Unauthorized',
    });
  });

  it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'])('deve responder 403 para %s', async (role) => {
    const response = await patch({ role }).expect(403);

    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Acesso negado — permissao insuficiente',
      error: 'Forbidden',
    });
    expect(prismaMock.eventPassenger.findUnique).not.toHaveBeenCalled();
  });

  it('deve responder 403 quando a inscrição é de outro circuito', async () => {
    const response = await patch({ circuitId: OTHER_CIRCUIT_ID }).expect(403);

    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Sem permissão para acessar recursos de outro circuito',
      error: 'Forbidden',
    });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['a inscrição', 'Inscrição não encontrada', () => prismaMock.eventPassenger.findUnique.mockResolvedValue(null)],
    [
      'o dia da inscrição',
      'Dia não encontrado na inscrição',
      () => prismaMock.eventPassengerDay.findUnique.mockReset().mockResolvedValue(null),
    ],
    ['o ônibus', 'Ônibus não encontrado', () => prismaMock.bus.findUnique.mockResolvedValue(null)],
  ])('deve responder 404 quando não existe %s', async (_resource, message, removeResource) => {
    removeResource();

    const response = await patch().expect(404);

    expect(response.body).toEqual({ statusCode: 404, message, error: 'Not Found' });
  });

  it('deve responder 409 com SEAT_TAKEN quando a poltrona está ocupada', async () => {
    mockPassengerDay({ occupant: { id: 'epd-2' } });

    const response = await patch().expect(409);

    expect(response.body).toEqual({
      statusCode: 409,
      message: 'Esta poltrona já está ocupada',
      error: 'Conflict',
      code: 'SEAT_TAKEN',
    });
    expect(prismaMock.eventPassengerDay.update).not.toHaveBeenCalled();
  });

  it.each(['FINISHED', 'CANCELLED', 'DRAFT'])('deve responder 409 quando o evento está %s', async (eventStatus) => {
    mockPassengerDay({ eventStatus });

    const response = await patch().expect(409);

    expect(response.body).toEqual({
      statusCode: 409,
      message: 'Só é possível trocar a poltrona em um evento aberto ou com inscrições encerradas',
      error: 'Conflict',
      code: 'EVENT_STATUS_INVALID',
    });
  });

  it('deve responder 409 quando o dia está cancelado', async () => {
    mockPassengerDay({ dayStatus: 'CANCELLED' });

    const response = await patch().expect(409);

    expect(response.body).toEqual({
      statusCode: 409,
      message: 'Não é possível trocar a poltrona em um dia cancelado',
      error: 'Conflict',
      code: 'EVENT_DAY_CANCELLED',
    });
  });
});
