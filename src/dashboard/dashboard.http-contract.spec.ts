import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { mockDeep, mockReset } from 'jest-mock-extended';
import request from 'supertest';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { BusOccupancyService } from '../buses/bus-occupancy.service';
import { createHttpContractApp } from '../common/http-testing/create-http-contract-app';
import { PdfService } from '../common/pdf/pdf.service';
import { XlsxService } from '../common/xlsx/xlsx.service';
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
    prismaMock.user.findUnique.mockResolvedValue({ isActive: true, sessionVersion: 0 } as never);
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

describe('GET /events/:eventId/dashboard — contrato HTTP', () => {
  const DASHBOARD_PATH = `/events/${EVENT_ID}/dashboard`;
  const CONGREGATION_ID = '33333333-3333-4333-8333-333333333333';
  const OTHER_CONGREGATION_ID = '44444444-4444-4444-8444-444444444444';
  const DAY_ID = '55555555-5555-4555-8555-555555555555';

  let app: NestFastifyApplication;
  const prismaMock = mockDeep<PrismaClient>();
  const jwtService = new JwtService({ secret: JWT_SECRET });

  beforeAll(async () => {
    app = await createHttpContractApp({
      controllers: [DashboardController],
      providers: [
        DashboardService,
        { provide: EventOverviewService, useValue: {} },
        { provide: PdfService, useValue: {} },
        { provide: XlsxService, useValue: {} },
        { provide: AuditRecorder, useValue: {} },
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: JwtService, useValue: jwtService },
        { provide: ConfigService, useValue: { get: () => JWT_SECRET } },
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
    prismaMock.user.findUnique.mockResolvedValue({ isActive: true, sessionVersion: 0 } as never);
    prismaMock.event.findUnique.mockResolvedValue({
      id: EVENT_ID,
      title: 'Assembleia de Circuito',
      type: 'CIRCUIT_ASSEMBLY',
      status: 'OPEN',
      ticketPrice: 40,
      registrationDeadline: new Date('2099-01-01T00:00:00Z'),
      paymentDeadline: new Date('2099-01-02T00:00:00Z'),
      venue: 'Salão',
      address: null,
      city: null,
      state: null,
      circuitId: CIRCUIT_ID,
      allCongregations: true,
      participatingCongregations: [],
      eventDays: [
        { id: DAY_ID, date: new Date('2099-02-01T00:00:00Z'), label: 'Dia 1', dayNumber: 1, status: 'ACTIVE' },
      ],
    } as never);
    prismaMock.congregation.findFirst.mockResolvedValue({ id: CONGREGATION_ID, name: 'Jardim Paulista' } as never);
    prismaMock.congregationEventStatus.findUnique.mockResolvedValue(null);
    (prismaMock.eventPassenger.groupBy as unknown as jest.Mock).mockResolvedValue([]);
    prismaMock.eventPassenger.count.mockResolvedValue(0);
    prismaMock.eventPassenger.findMany.mockResolvedValue([]);
    prismaMock.eventDay.findMany.mockResolvedValue([
      { id: DAY_ID, buses: [{ capacity: 46 }], _count: { eventPassengerDays: 22 } },
    ] as never);
  });

  function get(
    path: string,
    { role = 'CONGREGATION_COORDINATOR', circuitId = CIRCUIT_ID, congregationId = CONGREGATION_ID } = {},
  ): request.Test {
    const token = jwtService.sign({ sub: 'user-1', email: 'user@suoac.test', role, circuitId, congregationId });

    return request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${token}`);
  }

  it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'])(
    'deve responder os lugares livres para %s consultando inscritos só da própria congregação',
    async (role) => {
      const response = await get(`${DASHBOARD_PATH}?congregationId=${OTHER_CONGREGATION_ID}`, { role }).expect(200);
      const body = response.body as { event: { days: unknown[] }; congregation: { id: string } };

      expect(body.congregation.id).toBe(CONGREGATION_ID);
      expect(body.event.days).toEqual([
        {
          id: DAY_ID,
          date: '2099-02-01T00:00:00.000Z',
          label: 'Dia 1',
          dayNumber: 1,
          status: 'ACTIVE',
          freeSeats: 24,
        },
      ]);

      const scope = { where: expect.objectContaining({ congregationId: CONGREGATION_ID }) as unknown };
      expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(expect.objectContaining(scope));
      expect(prismaMock.eventPassenger.groupBy).toHaveBeenCalledWith(expect.objectContaining(scope));
      expect(prismaMock.eventPassenger.count).toHaveBeenCalledWith(expect.objectContaining(scope));
    },
  );

  it('deve responder 400 quando o id não é UUID', async () => {
    const response = await get('/events/nao-e-uuid/dashboard').expect(400);

    expect(response.body).toEqual({
      statusCode: 400,
      message: 'Validation failed (uuid is expected)',
      error: 'Bad Request',
    });
  });

  it('deve responder 401 sem sessão', async () => {
    const response = await request(app.getHttpServer()).get(DASHBOARD_PATH).expect(401);

    expect(response.body).toEqual({
      statusCode: 401,
      message: 'Token de autenticacao ausente',
      error: 'Unauthorized',
    });
  });

  it('deve responder 403 quando o evento é de outro circuito', async () => {
    const response = await get(DASHBOARD_PATH, { circuitId: OTHER_CIRCUIT_ID }).expect(403);

    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Sem permissão para acessar recursos de outro circuito',
      error: 'Forbidden',
    });
  });

  it('deve responder 404 quando o evento não existe', async () => {
    prismaMock.event.findUnique.mockResolvedValue(null);

    const response = await get(DASHBOARD_PATH).expect(404);

    expect(response.body).toEqual({ statusCode: 404, message: 'Evento não encontrado', error: 'Not Found' });
  });
});
