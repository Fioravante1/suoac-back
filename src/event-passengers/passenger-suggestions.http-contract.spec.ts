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
import { PassengerSuggestionsController } from './passenger-suggestions.controller';
import { PassengerSuggestionsService } from './passenger-suggestions.service';

const JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
const CIRCUIT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CIRCUIT_ID = '22222222-2222-4222-8222-222222222222';
const CONGREGATION_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_CONGREGATION_ID = '44444444-4444-4444-8444-444444444444';
const EVENT_ID = '55555555-5555-4555-8555-555555555555';

const CIRCUIT_CLAIMS = { role: 'CIRCUIT_COORDINATOR', congregationId: null };
const CONGREGATION_CLAIMS = { role: 'CONGREGATION_COORDINATOR', congregationId: CONGREGATION_ID };

describe('GET /events/:eventId/passenger-suggestions — contrato HTTP', () => {
  let app: NestFastifyApplication;
  const prismaMock = mockDeep<PrismaClient>();
  const jwtService = new JwtService({ secret: JWT_SECRET });

  beforeAll(async () => {
    app = await createHttpContractApp({
      controllers: [PassengerSuggestionsController],
      providers: [
        PassengerSuggestionsService,
        { provide: EncryptionService, useValue: { hash: () => 'hash', decrypt: () => '12345678X' } },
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
    mockEventOf(CIRCUIT_ID);
  });

  function mockEventOf(circuitId: string): void {
    prismaMock.event.findUnique.mockResolvedValue({
      circuitId,
      status: 'OPEN',
      allCongregations: true,
      participatingCongregations: [],
    } as never);
  }

  function get(query: object, claims: object = CIRCUIT_CLAIMS, eventId = EVENT_ID): request.Test {
    const token = jwtService.sign({ sub: 'user-1', email: 'ana@suoac.test', circuitId: CIRCUIT_ID, ...claims });

    return request(app.getHttpServer())
      .get(`/events/${eventId}/passenger-suggestions`)
      .query(query)
      .set('Authorization', `Bearer ${token}`);
  }

  it('deve responder 200 com a lista de sugestões', async () => {
    prismaMock.$queryRaw
      .mockResolvedValueOnce([
        {
          id: 'passenger-1',
          name: 'José Silva',
          rgEncrypted: 'cifrado',
          phone: null,
          congregationId: CONGREGATION_ID,
          congregationName: 'Central',
          alreadyEnrolled: true,
        },
      ])
      .mockResolvedValueOnce([]);

    const response = await get({ q: 'jose' }, CONGREGATION_CLAIMS).expect(200);

    expect(response.body).toEqual([
      {
        passengerId: 'passenger-1',
        name: 'José Silva',
        rg: '12345678X',
        phone: null,
        congregationId: CONGREGATION_ID,
        lastEvent: null,
        alreadyEnrolled: true,
      },
    ]);
  });

  it.each([
    ['q vazio', { q: '' }, 'q', 'q deve ter ao menos 2 caracteres'],
    ['q só com espaços', { q: '   ' }, 'q', 'q deve ter ao menos 2 caracteres'],
    ['q com 1 caractere', { q: 'j' }, 'q', 'q deve ter ao menos 2 caracteres'],
    ['q longo demais', { q: 'a'.repeat(201) }, 'q', 'q deve ter no máximo 200 caracteres'],
    ['limit abaixo de 1', { q: 'jose', limit: 0 }, 'limit', 'limit deve ser no mínimo 1'],
    ['limit acima de 20', { q: 'jose', limit: 21 }, 'limit', 'limit deve ser no máximo 20'],
    ['limit quebrado', { q: 'jose', limit: 2.5 }, 'limit', 'limit deve ser um número inteiro'],
    [
      'congregationId inválido',
      { q: 'jose', congregationId: 'abc' },
      'congregationId',
      'congregationId deve ser um UUID',
    ],
  ])('deve responder 400 para %s', async (_case, query, field, message) => {
    const response = await get(query).expect(400);

    expect(response.body).toEqual({
      statusCode: 400,
      message: [message],
      error: 'Bad Request',
      fields: [{ field, message }],
    });
  });

  it('deve responder 400 apontando q quando ele está ausente', async () => {
    const response = await get({}).expect(400);

    expect(response.body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
    expect((response.body as { fields: { field: string }[] }).fields.every(({ field }) => field === 'q')).toBe(true);
  });

  it('deve responder 400 quando o evento não é um UUID', async () => {
    await get({ q: 'jose' }, CIRCUIT_CLAIMS, 'abc').expect(400);
  });

  it('deve responder 403 para evento de outro circuito', async () => {
    mockEventOf(OTHER_CIRCUIT_ID);

    const response = await get({ q: 'jose' }).expect(403);

    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Sem permissão para acessar recursos de outro circuito',
      error: 'Forbidden',
    });
  });

  it('deve responder 403 quando o papel de congregação pede outra congregação', async () => {
    const response = await get({ q: 'jose', congregationId: OTHER_CONGREGATION_ID }, CONGREGATION_CLAIMS).expect(403);

    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Sem permissão para acessar recursos de outra congregação',
      error: 'Forbidden',
    });
  });

  it('deve responder 404 para evento inexistente', async () => {
    prismaMock.event.findUnique.mockResolvedValue(null);

    const response = await get({ q: 'jose' }).expect(404);

    expect(response.body).toEqual({ statusCode: 404, message: 'Evento não encontrado', error: 'Not Found' });
  });

  it.each([
    ['evento em rascunho', { status: 'DRAFT', allCongregations: true, participatingCongregations: [] }],
    [
      'evento de que a congregação não participa',
      {
        status: 'OPEN',
        allCongregations: false,
        participatingCongregations: [{ congregationId: OTHER_CONGREGATION_ID }],
      },
    ],
  ])('deve responder 404 ao papel de congregação para %s', async (_case, event) => {
    prismaMock.event.findUnique.mockResolvedValue({ circuitId: CIRCUIT_ID, ...event } as never);

    const response = await get({ q: 'jose' }, CONGREGATION_CLAIMS).expect(404);

    expect(response.body).toEqual({ statusCode: 404, message: 'Evento não encontrado', error: 'Not Found' });
  });

  it('deve responder 404 quando a congregação pedida é de outro circuito', async () => {
    prismaMock.congregation.findUnique.mockResolvedValue({ circuitId: OTHER_CIRCUIT_ID } as never);

    const response = await get({ q: 'jose', congregationId: OTHER_CONGREGATION_ID }).expect(404);

    expect(response.body).toEqual({
      statusCode: 404,
      message: 'Congregação não encontrada neste circuito',
      error: 'Not Found',
    });
  });
});
