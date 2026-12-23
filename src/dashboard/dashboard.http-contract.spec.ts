import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { mockDeep, mockReset } from 'jest-mock-extended';
import request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { BusOccupancyService } from '../buses/bus-occupancy.service';
import { createHttpContractApp } from '../common/http-testing/create-http-contract-app';
import type { PrismaClient } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { EventOverviewService } from './event-overview.service';

const JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
const CIRCUIT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CIRCUIT_ID = '99999999-9999-4999-8999-999999999999';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const PATH = `/events/${EVENT_ID}/overview`;

describe('GET /events/:eventId/overview — contrato HTTP', () => {
  let app: NestFastifyApplication;
  const prismaMock = mockDeep<PrismaClient>();
  const jwtService = new JwtService({ secret: JWT_SECRET });

  beforeAll(async () => {
    app = await createHttpContractApp({
      controllers: [DashboardController],
      providers: [
        EventOverviewService,
        { provide: DashboardService, useValue: {} },
        { provide: BusOccupancyService, useValue: { getEventOccupancy: () => Promise.resolve({ days: [] }) } },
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
    prismaMock.user.findUnique.mockResolvedValue({ sessionVersion: 0 } as never);
    prismaMock.event.findUnique.mockResolvedValue({
      circuitId: CIRCUIT_ID,
      status: 'OPEN',
      registrationDeadline: new Date('2099-01-01T00:00:00Z'),
      allCongregations: true,
      participatingCongregations: [],
    } as never);
    (prismaMock.eventPassenger.groupBy as unknown as jest.Mock).mockResolvedValue([]);
    prismaMock.congregation.findMany.mockResolvedValue([]);
    prismaMock.congregationEventStatus.findMany.mockResolvedValue([]);
    prismaMock.eventPassenger.aggregate.mockResolvedValue({
      _count: 0,
      _sum: { totalAmount: null, paidAmount: null },
    } as never);
  });

  function get(path: string, { role = 'CIRCUIT_COORDINATOR', circuitId = CIRCUIT_ID } = {}): request.Test {
    const token = jwtService.sign({ sub: 'user-1', email: 'coord@suoac.test', role, circuitId, congregationId: null });

    return request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${token}`);
  }

  it.each(['CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT'])('deve responder 200 para %s', async (role) => {
    const response = await get(PATH, { role }).expect(200);

    expect(response.body).toEqual({ congregations: [], alerts: [] });
  });

  it('deve responder 400 quando o id não é UUID', async () => {
    const response = await get('/events/nao-e-uuid/overview').expect(400);

    expect(response.body).toEqual({
      statusCode: 400,
      message: 'Validation failed (uuid is expected)',
      error: 'Bad Request',
    });
  });

  it('deve responder 401 sem sessão', async () => {
    const response = await request(app.getHttpServer()).get(PATH).expect(401);

    expect(response.body).toEqual({
      statusCode: 401,
      message: 'Token de autenticacao ausente',
      error: 'Unauthorized',
    });
  });

  it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'])('deve responder 403 para %s', async (role) => {
    const response = await get(PATH, { role }).expect(403);

    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Acesso negado — permissao insuficiente',
      error: 'Forbidden',
    });
    expect(prismaMock.event.findUnique).not.toHaveBeenCalled();
  });

  it('deve responder 403 quando o evento é de outro circuito', async () => {
    const response = await get(PATH, { circuitId: OTHER_CIRCUIT_ID }).expect(403);

    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Sem permissão para acessar recursos de outro circuito',
      error: 'Forbidden',
    });
  });

  it('deve responder 404 quando o evento não existe', async () => {
    prismaMock.event.findUnique.mockResolvedValue(null);

    const response = await get(PATH).expect(404);

    expect(response.body).toEqual({ statusCode: 404, message: 'Evento não encontrado', error: 'Not Found' });
  });
});
