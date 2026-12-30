import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { mockDeep, mockReset } from 'jest-mock-extended';
import request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { EncryptionService } from '../common/encryption/encryption.service';
import { createHttpContractApp } from '../common/http-testing/create-http-contract-app';
import type { PrismaClient } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { BusOccupancyController } from './bus-occupancy.controller';
import { BusOccupancyService } from './bus-occupancy.service';

const JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
const CIRCUIT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CIRCUIT_ID = '99999999-9999-4999-8999-999999999999';
const RESOURCE_ID = '22222222-2222-4222-8222-222222222222';

describe('Ocupação dos ônibus — contrato HTTP', () => {
  let app: NestFastifyApplication;
  const prismaMock = mockDeep<PrismaClient>();
  const jwtService = new JwtService({ secret: JWT_SECRET });

  beforeAll(async () => {
    app = await createHttpContractApp({
      controllers: [BusOccupancyController],
      providers: [
        BusOccupancyService,
        { provide: EncryptionService, useValue: { decrypt: () => '123456789' } },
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
    prismaMock.event.findUnique.mockResolvedValue({ circuitId: CIRCUIT_ID, eventDays: [] } as never);
    prismaMock.bus.findUnique.mockResolvedValue({
      id: RESOURCE_ID,
      number: 1,
      label: null,
      capacity: 46,
      eventDay: {
        id: 'day-1',
        date: new Date('2027-07-01T00:00:00Z'),
        label: 'Dia 1',
        departureTime: '06:30',
        returnTime: '18:00',
        event: { circuitId: CIRCUIT_ID },
      },
    } as never);
    prismaMock.eventDay.findFirst.mockResolvedValue({ id: RESOURCE_ID } as never);
    prismaMock.eventPassengerDay.findMany.mockResolvedValue([]);
    prismaMock.eventPassengerDay.count.mockResolvedValue(0);
  });

  function get(path: string, { role = 'CIRCUIT_COORDINATOR', circuitId = CIRCUIT_ID } = {}): request.Test {
    const token = jwtService.sign({ sub: 'user-1', email: 'coord@suoac.test', role, circuitId, congregationId: null });

    return request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${token}`);
  }

  describe.each([
    {
      route: 'GET /events/:eventId/occupancy',
      path: (id: string) => `/events/${id}/occupancy`,
      notFoundMessage: 'Evento não encontrado',
      success: { days: [] },
    },
    {
      route: 'GET /events/:eventId/days/:eventDayId/passengers-without-seat',
      path: (id: string) => `/events/${id}/days/${RESOURCE_ID}/passengers-without-seat`,
      notFoundMessage: 'Evento não encontrado',
      success: { data: [], meta: { total: 0, page: 1, limit: 20, totalPages: 0 } },
    },
    {
      route: 'GET /buses/:busId/passengers',
      path: (id: string) => `/buses/${id}/passengers`,
      notFoundMessage: 'Ônibus não encontrado',
      success: {
        bus: { id: RESOURCE_ID, number: 1, label: null, capacity: 46 },
        day: {
          eventDayId: 'day-1',
          date: '2027-07-01T00:00:00.000Z',
          label: 'Dia 1',
          departureTime: '06:30',
          returnTime: '18:00',
        },
        passengers: [],
      },
    },
  ])('$route', ({ path, notFoundMessage, success }) => {
    it.each(['CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT'])('deve responder 200 para %s', async (role) => {
      const response = await get(path(RESOURCE_ID), { role }).expect(200);

      expect(response.body).toEqual(success);
    });

    it('deve responder 400 quando o id não é UUID', async () => {
      const response = await get(path('nao-e-uuid')).expect(400);

      expect(response.body).toEqual({
        statusCode: 400,
        message: 'Validation failed (uuid is expected)',
        error: 'Bad Request',
      });
    });

    it('deve responder 401 sem sessão', async () => {
      const response = await request(app.getHttpServer()).get(path(RESOURCE_ID)).expect(401);

      expect(response.body).toEqual({
        statusCode: 401,
        message: 'Token de autenticacao ausente',
        error: 'Unauthorized',
      });
    });

    it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'])('deve responder 403 para %s', async (role) => {
      const response = await get(path(RESOURCE_ID), { role }).expect(403);

      expect(response.body).toEqual({
        statusCode: 403,
        message: 'Acesso negado — permissao insuficiente',
        error: 'Forbidden',
      });
      expect(prismaMock.event.findUnique).not.toHaveBeenCalled();
      expect(prismaMock.bus.findUnique).not.toHaveBeenCalled();
    });

    it('deve responder 403 quando o recurso é de outro circuito', async () => {
      const response = await get(path(RESOURCE_ID), { circuitId: OTHER_CIRCUIT_ID }).expect(403);

      expect(response.body).toEqual({
        statusCode: 403,
        message: 'Sem permissão para acessar recursos de outro circuito',
        error: 'Forbidden',
      });
      expect(prismaMock.eventPassengerDay.findMany).not.toHaveBeenCalled();
    });

    it('deve responder 404 quando o recurso não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);
      prismaMock.bus.findUnique.mockResolvedValue(null);

      const response = await get(path(RESOURCE_ID)).expect(404);

      expect(response.body).toEqual({ statusCode: 404, message: notFoundMessage, error: 'Not Found' });
    });
  });

  describe('passengers-without-seat — dia e paginação', () => {
    const path = `/events/${RESOURCE_ID}/days/${RESOURCE_ID}/passengers-without-seat`;

    it('deve responder 400 quando o id do dia não é UUID', async () => {
      const response = await get(`/events/${RESOURCE_ID}/days/nao-e-uuid/passengers-without-seat`).expect(400);

      expect(response.body).toEqual({
        statusCode: 400,
        message: 'Validation failed (uuid is expected)',
        error: 'Bad Request',
      });
    });

    it.each([
      ['page', 'page=0'],
      ['limit', 'limit=101'],
      ['limit', 'limit=abc'],
    ])('deve responder 400 apontando %s para ?%s', async (field, query) => {
      const response = await get(`${path}?${query}`).expect(400);

      expect(response.body).toMatchObject({
        statusCode: 400,
        error: 'Bad Request',
        fields: expect.arrayContaining([expect.objectContaining({ field })]) as unknown,
      });
    });

    it('deve responder 404 quando o dia não é do evento', async () => {
      prismaMock.eventDay.findFirst.mockResolvedValue(null);

      const response = await get(path).expect(404);

      expect(response.body).toEqual({ statusCode: 404, message: 'Dia do evento não encontrado', error: 'Not Found' });
    });
  });
});
