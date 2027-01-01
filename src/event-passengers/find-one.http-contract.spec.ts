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
const SECOND_CONGREGATION_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_CONGREGATION_ID = '44444444-4444-4444-8444-444444444444';
const ENROLLMENT_ID = '55555555-5555-4555-8555-555555555555';

describe('GET /event-passengers/:id — contrato HTTP', () => {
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

  function mockEnrollmentOf(congregationId: string): void {
    prismaMock.eventPassenger.findUnique.mockResolvedValue({
      id: ENROLLMENT_ID,
      congregationId,
      totalAmount: 40,
      paidAmount: 0,
      event: { circuitId: CIRCUIT_ID },
      passenger: { id: 'passenger-1', name: 'Ana Souza', rgEncrypted: 'cifrado', phone: null },
      eventPassengerDays: [],
    } as never);
  }

  function get(claims: object): request.Test {
    const token = jwtService.sign({ sub: 'user-1', email: 'ana@suoac.test', circuitId: CIRCUIT_ID, ...claims });

    return request(app.getHttpServer())
      .get(`/event-passengers/${ENROLLMENT_ID}`)
      .set('Authorization', `Bearer ${token}`);
  }

  it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'])(
    'deve responder 403 para %s de outra congregação do circuito',
    async (role) => {
      mockEnrollmentOf(OTHER_CONGREGATION_ID);

      const response = await get({ role, congregationId: CONGREGATION_ID }).expect(403);

      expect(response.body).toEqual({
        statusCode: 403,
        message: 'Sem permissão para operar passageiros de outra congregação',
        error: 'Forbidden',
      });
    },
  );

  it.each([CONGREGATION_ID, SECOND_CONGREGATION_ID])(
    'deve atender cada congregação de quem tem duas (%s)',
    async (congregationId) => {
      mockEnrollmentOf(congregationId);

      await get({
        role: 'CONGREGATION_COORDINATOR',
        congregationId: CONGREGATION_ID,
        congregationIds: [CONGREGATION_ID, SECOND_CONGREGATION_ID],
      }).expect(200);
    },
  );

  it.each(['CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT'])('deve atender %s em qualquer congregação', async (role) => {
    mockEnrollmentOf(OTHER_CONGREGATION_ID);

    await get({ role, congregationId: null }).expect(200);
  });
});
