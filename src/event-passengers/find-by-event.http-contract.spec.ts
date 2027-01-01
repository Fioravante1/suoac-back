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
import { EncryptionService } from '../common/encryption/encryption.service';
import { createHttpContractApp } from '../common/http-testing/create-http-contract-app';
import { PdfService } from '../common/pdf/pdf.service';
import { XlsxService } from '../common/xlsx/xlsx.service';
import { CongregationEventStatusService } from '../congregation-event-status/congregation-event-status.service';
import type { PrismaClient } from '../generated/prisma/client';
import { PassengersService } from '../passengers/passengers.service';
import { PrismaService } from '../prisma/prisma.service';
import { EventPassengersController } from './event-passengers.controller';
import { EventPassengersService } from './event-passengers.service';

const JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
const CIRCUIT_ID = '11111111-1111-4111-8111-111111111111';
const CONGREGATION_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_CIRCUIT_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_CONGREGATION_ID = '44444444-4444-4444-8444-444444444444';
const EVENT_ID = '55555555-5555-4555-8555-555555555555';
const DAY_ID = '66666666-6666-4666-8666-666666666666';

describe('GET /events/:eventId/passengers — contrato HTTP', () => {
  let app: NestFastifyApplication;
  const prismaMock = mockDeep<PrismaClient>();
  const jwtService = new JwtService({ secret: JWT_SECRET });

  beforeAll(async () => {
    app = await createHttpContractApp({
      controllers: [EventPassengersController],
      providers: [
        EventPassengersService,
        { provide: AuditRecorder, useValue: {} },
        { provide: SeatAllocationService, useValue: {} },
        { provide: SeatReassignmentService, useValue: {} },
        { provide: PassengersService, useValue: {} },
        { provide: CongregationEventStatusService, useValue: {} },
        { provide: PdfService, useValue: {} },
        { provide: XlsxService, useValue: {} },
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
    prismaMock.user.findUnique.mockResolvedValue({ isActive: true, sessionVersion: 0 } as never);
  });

  function mockEvent(overrides: object = {}): void {
    prismaMock.event.findUnique.mockResolvedValue({
      id: EVENT_ID,
      circuitId: CIRCUIT_ID,
      allCongregations: true,
      participatingCongregations: [],
      ...overrides,
    } as never);
  }

  function get(query: string, claims: object = {}): request.Test {
    const token = jwtService.sign({
      sub: 'user-1',
      email: 'ana@suoac.test',
      circuitId: CIRCUIT_ID,
      role: 'CIRCUIT_COORDINATOR',
      congregationId: null,
      ...claims,
    });

    return request(app.getHttpServer())
      .get(`/events/${EVENT_ID}/passengers${query}`)
      .set('Authorization', `Bearer ${token}`);
  }

  it.each([
    { field: 'daysMatch', message: 'daysMatch must be one of the following values: any, all' },
    { field: 'sort', message: 'sort must be one of the following values: name, congregation, openAmount, recent' },
    { field: 'withoutSeat', message: 'withoutSeat must be a boolean value' },
  ])('deve responder 400 quando $field é inválido', async ({ field, message }) => {
    const response = await get(`?${field}=invalido`).expect(400);

    expect(response.body).toEqual({
      statusCode: 400,
      message: [message],
      error: 'Bad Request',
      fields: [{ field, message }],
    });
  });

  it('deve responder 403 quando o evento é de outro circuito', async () => {
    mockEvent({ circuitId: OTHER_CIRCUIT_ID });

    const response = await get('?q=123456789').expect(403);

    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Sem permissão para acessar recursos de outro circuito',
      error: 'Forbidden',
    });
  });

  it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'])(
    'deve responder 403 para %s que pede outra congregação',
    async (role) => {
      mockEvent();

      const response = await get(`?congregationId=${OTHER_CONGREGATION_ID}`, {
        role,
        congregationId: CONGREGATION_ID,
      }).expect(403);

      expect(response.body).toEqual({
        statusCode: 403,
        message: 'Sem permissão para acessar recursos de outra congregação',
        error: 'Forbidden',
      });
    },
  );

  it('deve responder 403 com código quando a congregação não participa do evento', async () => {
    mockEvent({ allCongregations: false, participatingCongregations: [{ congregationId: OTHER_CONGREGATION_ID }] });

    const response = await get('', { role: 'CONGREGATION_COORDINATOR', congregationId: CONGREGATION_ID }).expect(403);

    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Esta congregação não participa deste evento',
      error: 'Forbidden',
      code: 'CONGREGATION_NOT_PARTICIPATING',
    });
  });

  it('deve responder 404 quando o evento não existe', async () => {
    prismaMock.event.findUnique.mockResolvedValue(null);

    const response = await get('').expect(404);

    expect(response.body).toEqual({ statusCode: 404, message: 'Evento não encontrado', error: 'Not Found' });
  });

  it('deve responder 404 quando a congregação filtrada é de outro circuito', async () => {
    mockEvent();
    prismaMock.congregation.findUnique.mockResolvedValue({ circuitId: OTHER_CIRCUIT_ID } as never);

    const response = await get(`?congregationId=${OTHER_CONGREGATION_ID}`).expect(404);

    expect(response.body).toEqual({
      statusCode: 404,
      message: 'Congregação não encontrada neste circuito',
      error: 'Not Found',
    });
  });

  it.each(['any', 'all'])('deve responder 422 quando o dia não é do evento, com daysMatch=%s', async (daysMatch) => {
    mockEvent();
    prismaMock.eventDay.findMany.mockResolvedValue([]);

    const response = await get(`?eventDayIds=${DAY_ID}&daysMatch=${daysMatch}`).expect(422);

    expect(response.body).toEqual({
      statusCode: 422,
      message: `Dia não pertence ao evento: ${DAY_ID}`,
      error: 'Unprocessable Entity',
    });
  });

  it('deve responder 200 com facets, mantendo data, meta e financialSummary', async () => {
    mockEvent();
    prismaMock.eventPassenger.findMany.mockResolvedValue([]);
    prismaMock.eventPassenger.count.mockResolvedValue(0);
    prismaMock.eventDay.findMany.mockResolvedValue([]);
    prismaMock.$transaction.mockResolvedValue([0, []]);
    (prismaMock.eventPassenger.groupBy as unknown as jest.Mock).mockResolvedValue([]);

    const response = await get('?withoutSeat=true&sort=recent').expect(200);

    const emptyStatus = { count: 0, totalAmount: '0.00', paidAmount: '0.00', openAmount: '0.00' };
    expect(response.body).toEqual({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
      financialSummary: {
        totalPassengers: 0,
        totalExpected: '0.00',
        totalReceived: '0.00',
        totalPending: '0.00',
        byStatus: { paid: 0, partial: 0, pending: 0, exempt: 0 },
      },
      facets: {
        byStatus: { PENDING: emptyStatus, PARTIAL: emptyStatus, PAID: emptyStatus, EXEMPT: emptyStatus },
        byDay: [],
        withoutSeat: 0,
      },
    });
  });
});
