import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { mockDeep, mockReset } from 'jest-mock-extended';
import request from 'supertest';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { EncryptionService } from '../common/encryption/encryption.service';
import { createHttpContractApp } from '../common/http-testing/create-http-contract-app';
import type { PrismaClient } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PassengersController } from './passengers.controller';
import { PassengersService } from './passengers.service';

const JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
const CIRCUIT_ID = '11111111-1111-4111-8111-111111111111';
const CONGREGATION_ID = '22222222-2222-4222-8222-222222222222';
const SECOND_CONGREGATION_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_CONGREGATION_ID = '44444444-4444-4444-8444-444444444444';
const PASSENGER_ID = '55555555-5555-4555-8555-555555555555';
const RG = '123456789';
const CONGREGATION_ROLES = ['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'];

interface PassengerRoute {
  method: 'get' | 'post' | 'patch' | 'delete';
  path: string;
  status: number;
  body?: object;
}

/** As rotas que alcançam a congregação do recurso, pelo caminho ou pelo passageiro. */
function buildRoutes(congregationId: string): PassengerRoute[] {
  return [
    {
      method: 'post',
      path: `/congregations/${congregationId}/passengers`,
      status: 201,
      body: { name: 'Ana Souza', rg: RG },
    },
    { method: 'get', path: `/congregations/${congregationId}/passengers`, status: 200 },
    { method: 'get', path: `/congregations/${congregationId}/passengers/search?q=Ana`, status: 200 },
    { method: 'get', path: `/congregations/${congregationId}/passengers/search?q=${RG}`, status: 200 },
    { method: 'get', path: `/passengers/${PASSENGER_ID}`, status: 200 },
    { method: 'patch', path: `/passengers/${PASSENGER_ID}`, status: 200, body: { name: 'Ana Lima' } },
    { method: 'delete', path: `/passengers/${PASSENGER_ID}`, status: 204 },
  ];
}

describe('Passageiros por congregação — contrato HTTP', () => {
  let app: NestFastifyApplication;
  const prismaMock = mockDeep<PrismaClient>();
  const jwtService = new JwtService({ secret: JWT_SECRET });

  beforeAll(async () => {
    app = await createHttpContractApp({
      controllers: [PassengersController],
      providers: [
        PassengersService,
        AuditRecorder,
        { provide: EncryptionService, useValue: { encrypt: () => 'cifrado', decrypt: () => RG, hash: () => 'hash' } },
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
    prismaMock.$transaction.mockImplementation((fn: (tx: PrismaClient) => Promise<unknown>) => fn(prismaMock));
    prismaMock.user.findUnique.mockResolvedValue({ isActive: true, sessionVersion: 0 } as never);
  });

  function mockPassengerOf(congregationId: string): void {
    const passenger = {
      id: PASSENGER_ID,
      name: 'Ana Souza',
      rgEncrypted: 'cifrado',
      rgHash: 'hash',
      phone: null,
      observations: null,
      congregationId,
      congregation: { circuitId: CIRCUIT_ID },
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    };

    prismaMock.congregation.findFirst.mockResolvedValue({ id: congregationId, circuitId: CIRCUIT_ID } as never);
    // Só a busca por `id` acha a pessoa: a busca por RG, no cadastro novo, não encontra repetido.
    prismaMock.passenger.findUnique.mockImplementation(((args: { where: { id?: string } }) =>
      Promise.resolve(args.where.id ? passenger : null)) as never);
    prismaMock.passenger.findMany.mockResolvedValue([passenger] as never);
    prismaMock.passenger.count.mockResolvedValue(1);
    prismaMock.passenger.create.mockResolvedValue(passenger);
    prismaMock.passenger.update.mockResolvedValue(passenger);
    prismaMock.eventPassenger.count.mockResolvedValue(0);
  }

  function send(route: PassengerRoute, claims: object): request.Test {
    const token = jwtService.sign({ sub: 'user-1', email: 'ana@suoac.test', circuitId: CIRCUIT_ID, ...claims });

    return request(app.getHttpServer())
      [route.method](route.path)
      .set('Authorization', `Bearer ${token}`)
      .send(route.body);
  }

  describe.each(buildRoutes(OTHER_CONGREGATION_ID))('$method $path', (route) => {
    beforeEach(() => mockPassengerOf(OTHER_CONGREGATION_ID));

    it.each(CONGREGATION_ROLES)('deve responder 403 para %s de outra congregação do circuito', async (role) => {
      const response = await send(route, { role, congregationId: CONGREGATION_ID }).expect(403);

      expect(response.body).toEqual({
        statusCode: 403,
        message: 'Sem permissão para operar passageiros de outra congregação',
        error: 'Forbidden',
      });
      expect(prismaMock.passenger.findMany).not.toHaveBeenCalled();
      expect(prismaMock.passenger.create).not.toHaveBeenCalled();
      expect(prismaMock.passenger.update).not.toHaveBeenCalled();
      expect(prismaMock.passenger.delete).not.toHaveBeenCalled();
    });

    it('deve responder 403 para papel da congregação sem vínculo nenhum', async () => {
      await send(route, { role: 'CONGREGATION_COORDINATOR', congregationId: null }).expect(403);
    });

    it.each(['CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT'])('deve atender %s em qualquer congregação', async (role) => {
      await send(route, { role, congregationId: null }).expect(route.status);
    });
  });

  describe.each([CONGREGATION_ID, SECOND_CONGREGATION_ID])('usuário vinculado a duas congregações (%s)', (id) => {
    it.each(buildRoutes(id))('deve atender $method $path', async (route) => {
      mockPassengerOf(id);

      await send(route, {
        role: 'CONGREGATION_COORDINATOR',
        congregationId: CONGREGATION_ID,
        congregationIds: [CONGREGATION_ID, SECOND_CONGREGATION_ID],
      }).expect(route.status);
    });
  });
});
