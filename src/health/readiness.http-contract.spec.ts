import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { createHttpContractApp } from '../common/http-testing/create-http-contract-app';
import { PrismaService } from '../prisma/prisma.service';
import { HealthController } from './health.controller';
import { ReadinessController } from './readiness.controller';
import { READINESS_TIMEOUT_MS, ReadinessService } from './readiness.service';

const JWT_SECRET = 'segredo-apenas-para-este-teste-0001';

const UNAVAILABLE_BODY = {
  statusCode: 503,
  message: 'Serviço indisponível no momento',
  error: 'Service Unavailable',
};

describe('GET /ready (contrato HTTP)', () => {
  const queryRaw = jest.fn<Promise<unknown>, unknown[]>();
  let app: NestFastifyApplication;

  beforeEach(async () => {
    queryRaw.mockReset();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    app = await createHttpContractApp({
      imports: [JwtModule.register({ secret: JWT_SECRET })],
      controllers: [HealthController, ReadinessController],
      providers: [
        ReadinessService,
        { provide: PrismaService, useValue: { client: { $queryRaw: queryRaw } } },
        { provide: ConfigService, useValue: { get: () => JWT_SECRET } },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
      ],
    });
  });

  afterEach(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  it('responde 200 sem autenticação quando o banco responde', async () => {
    queryRaw.mockResolvedValue([{ '?column?': 1 }]);

    const response = await request(app.getHttpServer()).get('/ready').expect(200);

    expect(response.body).toEqual({ status: 'ok' });
  });

  it('responde 503 sem detalhe do erro quando o banco falha, e o /health segue em 200', async () => {
    queryRaw.mockRejectedValue(new Error('connect ECONNREFUSED banco-interno:5432 usuario_interno'));

    const response = await request(app.getHttpServer()).get('/ready').expect(503);

    expect(response.body).toEqual(UNAVAILABLE_BODY);
    await request(app.getHttpServer()).get('/health').expect(200, { status: 'ok' });
  });

  it(
    'responde 503 quando o banco não responde no tempo limite',
    async () => {
      queryRaw.mockReturnValue(new Promise(() => undefined));

      const response = await request(app.getHttpServer()).get('/ready').expect(503);

      expect(response.body).toEqual(UNAVAILABLE_BODY);
    },
    READINESS_TIMEOUT_MS + 3000,
  );
});
