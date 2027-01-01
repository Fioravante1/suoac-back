import { type CanActivate, type ExecutionContext } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import request from 'supertest';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import { EVENT_ERROR_CODES } from '../common/exceptions/field-error.util';
import { createHttpContractApp } from '../common/http-testing/create-http-contract-app';
import { PdfService } from '../common/pdf/pdf.service';
import { XlsxService } from '../common/xlsx/xlsx.service';
import { DashboardController } from '../dashboard/dashboard.controller';
import { DashboardService } from '../dashboard/dashboard.service';
import { EventOverviewService } from '../dashboard/event-overview.service';
import type { PrismaClient } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EventsController } from './events.controller';
import { EventsService } from './events.service';

const CIRCUIT_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const CONG_1 = '33333333-3333-4333-8333-333333333333';
const CONG_2 = '44444444-4444-4444-8444-444444444444';

let activeRole: 'CIRCUIT_COORDINATOR' | 'CONGREGATION_COORDINATOR' = 'CIRCUIT_COORDINATOR';
let activeCongregationId: string | null = null;

class DynamicRoleGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ user?: Record<string, unknown> }>();
    req.user = {
      sub: '55555555-5555-4555-8555-555555555555',
      email: 'coord@suoac.org',
      role: activeRole,
      circuitId: CIRCUIT_ID,
      congregationId: activeCongregationId,
    };
    return true;
  }
}

function baseCreatePayload(): Record<string, unknown> {
  return {
    title: 'Assembleia SP 2026',
    type: 'ASSEMBLY',
    ticketPrice: 45,
    registrationDeadline: '2026-09-10',
    paymentDeadline: '2026-09-15',
    venue: 'Salão de Assembleias',
    days: [{ date: '2026-09-20', departureTime: '06:00', returnTime: '18:00' }],
  };
}

describe('EventsController — contrato HTTP de erros de participação (SUC-102)', () => {
  let app: NestFastifyApplication;
  let prismaMock: DeepMockProxy<PrismaClient>;

  beforeAll(async () => {
    prismaMock = mockDeep<PrismaClient>();
    const auditMock = { record: jest.fn().mockResolvedValue(undefined) };

    app = await createHttpContractApp({
      controllers: [EventsController, DashboardController],
      providers: [
        EventsService,
        DashboardService,
        { provide: EventOverviewService, useValue: {} },
        { provide: APP_GUARD, useClass: DynamicRoleGuard },
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: AuditRecorder, useValue: auditMock },
        { provide: PdfService, useValue: {} },
        { provide: XlsxService, useValue: {} },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    activeRole = 'CIRCUIT_COORDINATOR';
    activeCongregationId = null;
    prismaMock.circuit.findUnique.mockResolvedValue({ id: CIRCUIT_ID } as never);
  });

  it('deve retornar 400 com fields quando congregationIds contém UUID inválido', async () => {
    const response = await request(app.getHttpServer())
      .post(`/circuits/${CIRCUIT_ID}/events`)
      .send({ ...baseCreatePayload(), allCongregations: false, congregationIds: ['nao-e-uuid'] })
      .expect(400);

    expect(response.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      fields: expect.arrayContaining([expect.objectContaining({ field: 'congregationIds' })]) as unknown,
    });
  });

  it('deve retornar 422 EVENT_CONGREGATIONS_REQUIRED quando allCongregations é false sem congregações', async () => {
    const response = await request(app.getHttpServer())
      .post(`/circuits/${CIRCUIT_ID}/events`)
      .send({ ...baseCreatePayload(), allCongregations: false, congregationIds: [] })
      .expect(422);

    expect(response.body).toMatchObject({
      statusCode: 422,
      field: 'congregationIds',
      code: EVENT_ERROR_CODES.CONGREGATIONS_REQUIRED,
    });
  });

  it('deve retornar 422 EVENT_CONGREGATIONS_CONFLICT quando allCongregations é true com congregationIds', async () => {
    const response = await request(app.getHttpServer())
      .post(`/circuits/${CIRCUIT_ID}/events`)
      .send({ ...baseCreatePayload(), allCongregations: true, congregationIds: [CONG_1] })
      .expect(422);

    expect(response.body).toMatchObject({
      statusCode: 422,
      field: 'congregationIds',
      code: EVENT_ERROR_CODES.CONGREGATIONS_CONFLICT,
    });
  });

  it('deve retornar 422 EVENT_CONGREGATION_INVALID quando alguma congregação não pertence ao circuito', async () => {
    prismaMock.congregation.findMany.mockResolvedValue([{ id: CONG_1 }] as never);

    const response = await request(app.getHttpServer())
      .post(`/circuits/${CIRCUIT_ID}/events`)
      .send({ ...baseCreatePayload(), allCongregations: false, congregationIds: [CONG_1, CONG_2] })
      .expect(422);

    expect(response.body).toMatchObject({
      statusCode: 422,
      field: 'congregationIds',
      code: EVENT_ERROR_CODES.CONGREGATION_INVALID,
    });
  });

  it('deve retornar 422 CONGREGATION_HAS_ENROLLMENTS ao desmarcar congregação com inscritos', async () => {
    const existing = {
      id: EVENT_ID,
      circuitId: CIRCUIT_ID,
      status: 'OPEN',
      allCongregations: true,
      participatingCongregations: [],
      cancelledBy: null,
    };
    prismaMock.event.findUnique.mockResolvedValue(existing as never);
    prismaMock.$transaction.mockImplementation(async (cb: unknown) => {
      const tx = mockDeep<PrismaClient>();
      tx.event.findUnique.mockResolvedValue(existing as never);
      tx.congregation.findMany.mockResolvedValue([{ id: CONG_1 }] as never);
      tx.eventPassenger.findMany.mockResolvedValue([{ congregationId: CONG_2 }] as never);
      return (cb as (client: PrismaClient) => Promise<unknown>)(tx);
    });

    const response = await request(app.getHttpServer())
      .patch(`/events/${EVENT_ID}`)
      .send({ allCongregations: false, congregationIds: [CONG_1] })
      .expect(422);

    expect(response.body).toMatchObject({
      statusCode: 422,
      field: 'congregationIds',
      code: EVENT_ERROR_CODES.CONGREGATION_HAS_ENROLLMENTS,
    });
  });

  it('deve retornar 404 em GET /events/:id para usuário de congregação não participante', async () => {
    activeRole = 'CONGREGATION_COORDINATOR';
    activeCongregationId = CONG_1;
    prismaMock.event.findUnique.mockResolvedValue({
      id: EVENT_ID,
      circuitId: CIRCUIT_ID,
      status: 'OPEN',
      allCongregations: false,
      participatingCongregations: [{ congregationId: CONG_2 }],
      eventDays: [],
      cancelledBy: null,
    } as never);

    const response = await request(app.getHttpServer()).get(`/events/${EVENT_ID}`).expect(404);

    expect(response.body).toMatchObject({
      statusCode: 404,
      message: 'Evento não encontrado',
    });
  });

  it('deve retornar 403 CONGREGATION_NOT_PARTICIPATING no dashboard de congregação não participante', async () => {
    activeRole = 'CONGREGATION_COORDINATOR';
    activeCongregationId = CONG_1;
    prismaMock.event.findUnique.mockResolvedValue({
      id: EVENT_ID,
      circuitId: CIRCUIT_ID,
      status: 'OPEN',
      allCongregations: false,
      participatingCongregations: [{ congregationId: CONG_2 }],
      eventDays: [],
    } as never);
    prismaMock.congregation.findFirst.mockResolvedValue({ id: CONG_1, name: 'Central' } as never);

    const response = await request(app.getHttpServer()).get(`/events/${EVENT_ID}/dashboard`).expect(403);

    expect(response.body).toMatchObject({
      statusCode: 403,
      code: EVENT_ERROR_CODES.CONGREGATION_NOT_PARTICIPATING,
    });
  });

  it('deve retornar 422 EVENT_FIELD_NOT_EDITABLE ao tentar editar participação em evento CLOSED', async () => {
    prismaMock.event.findUnique.mockResolvedValue({
      id: EVENT_ID,
      circuitId: CIRCUIT_ID,
      status: 'CLOSED',
      allCongregations: true,
      participatingCongregations: [],
      cancelledBy: null,
    } as never);

    const response = await request(app.getHttpServer())
      .patch(`/events/${EVENT_ID}`)
      .send({ allCongregations: false, congregationIds: [CONG_1] })
      .expect(422);

    expect(response.body).toMatchObject({
      statusCode: 422,
      code: EVENT_ERROR_CODES.FIELD_NOT_EDITABLE,
    });
  });
});
