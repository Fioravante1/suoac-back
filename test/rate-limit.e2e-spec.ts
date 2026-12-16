import rateLimit from '@fastify/rate-limit';
import { Controller, Get } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import {
  BFF_SECRET_HEADER,
  CLIENT_IP_HEADER,
  buildRateLimitKeyGenerator,
} from '../src/common/rate-limit/rate-limit-key.util';

const BFF_SECRET = 'segredo-compartilhado-bff-para-teste-e2e-0001';

@Controller('limitado')
class LimitedController {
  @Get()
  find(): { ok: boolean } {
    return { ok: true };
  }
}

describe('Limite de requisições do @fastify/rate-limit (e2e)', () => {
  let app: NestFastifyApplication;

  beforeEach(async () => {
    const moduleFixture = await Test.createTestingModule({ controllers: [LimitedController] }).compile();

    app = moduleFixture.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    // Mesmo registro do main.ts, com teto 1 para a segunda requisição já estourar.
    await app.register(rateLimit, {
      max: 1,
      timeWindow: '1 minute',
      keyGenerator: buildRateLimitKeyGenerator(BFF_SECRET),
    });
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it('responde 429 no formato de erro do projeto, e não 500, ao estourar o limite', async () => {
    await request(app.getHttpServer()).get('/limitado').expect(200);

    const response = await request(app.getHttpServer()).get('/limitado').expect(429);

    expect(response.body).toEqual({
      statusCode: 429,
      message: 'Muitas requisições em pouco tempo. Aguarde um instante e tente novamente.',
      error: 'Too Many Requests',
    });
    expect(response.headers['retry-after']).toBeDefined();
  });

  it('separa os baldes de dois usuários distintos atrás do BFF autenticado', async () => {
    await request(app.getHttpServer())
      .get('/limitado')
      .set(BFF_SECRET_HEADER, BFF_SECRET)
      .set(CLIENT_IP_HEADER, '198.51.100.1')
      .expect(200);

    // Segundo usuário atrás do mesmo BFF tem balde próprio e passa.
    await request(app.getHttpServer())
      .get('/limitado')
      .set(BFF_SECRET_HEADER, BFF_SECRET)
      .set(CLIENT_IP_HEADER, '198.51.100.2')
      .expect(200);

    // Repetir o primeiro usuário estoura apenas o balde dele.
    await request(app.getHttpServer())
      .get('/limitado')
      .set(BFF_SECRET_HEADER, BFF_SECRET)
      .set(CLIENT_IP_HEADER, '198.51.100.1')
      .expect(429);
  });

  it('ignora X-Client-IP quando o cliente não apresenta X-BFF-Secret válido', async () => {
    await request(app.getHttpServer()).get('/limitado').set(CLIENT_IP_HEADER, '198.51.100.10').expect(200);

    // Mesmo trocando X-Client-IP, sem segredo válido cai no mesmo balde de request.ip.
    await request(app.getHttpServer()).get('/limitado').set(CLIENT_IP_HEADER, '198.51.100.11').expect(429);
  });

  it('ignora X-Client-IP quando X-BFF-Secret é inválido', async () => {
    await request(app.getHttpServer())
      .get('/limitado')
      .set(BFF_SECRET_HEADER, 'segredo-falso')
      .set(CLIENT_IP_HEADER, '198.51.100.20')
      .expect(200);

    await request(app.getHttpServer())
      .get('/limitado')
      .set(BFF_SECRET_HEADER, 'segredo-falso')
      .set(CLIENT_IP_HEADER, '198.51.100.21')
      .expect(429);
  });
});
