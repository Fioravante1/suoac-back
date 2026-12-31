import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { mockDeep, mockReset } from 'jest-mock-extended';
import request from 'supertest';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { EmailSender } from '../common/email/email-sender';
import { createHttpContractApp } from '../common/http-testing/create-http-contract-app';
import type { PrismaClient } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CongregationTeamController } from './congregation-team.controller';
import { CongregationTeamService } from './congregation-team.service';

const JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
const CIRCUIT_ID = '11111111-1111-4111-8111-111111111111';
const CONGREGATION_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_CONGREGATION_ID = '44444444-4444-4444-8444-444444444444';
const TEAM_PATH = `/congregations/${CONGREGATION_ID}/team`;
const PATH = `${TEAM_PATH}/members`;
const FORBIDDEN_ROLE = {
  statusCode: 403,
  message: 'Acesso negado — permissao insuficiente',
  error: 'Forbidden',
};

describe('GET /congregations/:congregationId/team/members — contrato HTTP', () => {
  let app: NestFastifyApplication;
  const prismaMock = mockDeep<PrismaClient>();
  const jwtService = new JwtService({ secret: JWT_SECRET });

  beforeAll(async () => {
    app = await createHttpContractApp({
      controllers: [CongregationTeamController],
      providers: [
        CongregationTeamService,
        { provide: EmailSender, useValue: {} },
        { provide: AuditRecorder, useValue: {} },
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
    prismaMock.congregation.findUnique.mockResolvedValue({
      id: CONGREGATION_ID,
      name: 'Jardim Paulista',
      code: '31245',
      circuitId: CIRCUIT_ID,
    } as never);
    prismaMock.user.findMany.mockResolvedValue([]);
  });

  function member(id: string, name: string, role: string): Record<string, unknown> {
    return {
      id,
      name,
      role,
      email: `${id}@suoac.test`,
      phone: '19999990000',
      congregationId: CONGREGATION_ID,
      congregations: [],
    };
  }

  function get(path: string, { role = 'CONGREGATION_ASSISTANT', congregationId = CONGREGATION_ID } = {}): request.Test {
    const token = jwtService.sign({
      sub: 'user-1',
      email: 'user@suoac.test',
      role,
      circuitId: CIRCUIT_ID,
      congregationId,
    });

    return request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${token}`);
  }

  it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'])(
    'deve responder nome e papel, sem contato, para %s',
    async (role) => {
      prismaMock.user.findMany.mockResolvedValue([
        member('paulo', 'Paulo Lima', 'CONGREGATION_ASSISTANT'),
        member('ana', 'Ana Souza', 'CONGREGATION_COORDINATOR'),
      ] as never);

      const response = await get(PATH, { role }).expect(200);

      expect(response.body).toEqual({
        members: [
          { id: 'ana', name: 'Ana Souza', role: 'CONGREGATION_COORDINATOR' },
          { id: 'paulo', name: 'Paulo Lima', role: 'CONGREGATION_ASSISTANT' },
        ],
      });
    },
  );

  it('deve usar o papel principal na congregação principal e o do vínculo nas demais', async () => {
    prismaMock.user.findMany.mockResolvedValue([
      // Promovido depois do convite: o vínculo ficou com o papel antigo.
      {
        ...member('paulo', 'Paulo Lima', 'CONGREGATION_COORDINATOR'),
        congregations: [{ role: 'CONGREGATION_ASSISTANT' }],
      },
      // Coordena outra congregação e só ajuda nesta.
      {
        ...member('rita', 'Rita Alves', 'CONGREGATION_COORDINATOR'),
        congregationId: OTHER_CONGREGATION_ID,
        congregations: [{ role: 'CONGREGATION_ASSISTANT' }],
      },
    ] as never);

    const response = await get(PATH).expect(200);

    expect(response.body).toEqual({
      members: [
        { id: 'paulo', name: 'Paulo Lima', role: 'CONGREGATION_COORDINATOR' },
        { id: 'rita', name: 'Rita Alves', role: 'CONGREGATION_ASSISTANT' },
      ],
    });
  });

  it('deve manter a equipe com contatos fechada ao assistente', async () => {
    const response = await get(TEAM_PATH).expect(403);

    expect(response.body).toEqual(FORBIDDEN_ROLE);
  });

  it('deve responder 400 quando o id não é UUID', async () => {
    const response = await get('/congregations/nao-e-uuid/team/members').expect(400);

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

  it.each(['CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT'])('deve responder 403 para %s', async (role) => {
    const response = await get(PATH, { role }).expect(403);

    expect(response.body).toEqual(FORBIDDEN_ROLE);
  });

  it('deve responder 403 para quem é de outra congregação, sem ler a equipe', async () => {
    const response = await get(PATH, { congregationId: OTHER_CONGREGATION_ID }).expect(403);

    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Sem permissão para operar equipe da congregação de outra congregação',
      error: 'Forbidden',
    });
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it('deve responder 404 quando a congregação não existe', async () => {
    prismaMock.congregation.findUnique.mockResolvedValue(null);

    const response = await get(PATH).expect(404);

    expect(response.body).toEqual({ statusCode: 404, message: 'Congregação não encontrada', error: 'Not Found' });
  });
});
