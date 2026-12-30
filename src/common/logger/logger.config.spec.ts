import { Writable } from 'stream';
import { Controller, Get } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { LoggerModule } from 'nestjs-pino';
import type { Options } from 'pino-http';
import { getLoggerConfig, isHealthcheckRequest } from './logger.config';

@Controller()
class ProbeController {
  @Get('health')
  health(): { status: string } {
    return { status: 'ok' };
  }

  @Get('ping')
  ping(): { status: string } {
    return { status: 'ok' };
  }
}

describe('isHealthcheckRequest', () => {
  it('deve reconhecer o healthcheck pela URL original quando o middie reescreveu req.url', () => {
    // Formato que o pino-http recebe atrás do middie com o padrão `*path`.
    expect(isHealthcheckRequest({ url: '/', originalUrl: '/health' })).toBe(true);
  });

  it('deve reconhecer o healthcheck com query string', () => {
    expect(isHealthcheckRequest({ url: '/', originalUrl: '/health?probe=coolify' })).toBe(true);
  });

  it('deve reconhecer o healthcheck pela url quando não há originalUrl', () => {
    expect(isHealthcheckRequest({ url: '/health' })).toBe(true);
  });

  it('deve reconhecer a verificação de prontidão', () => {
    expect(isHealthcheckRequest({ url: '/', originalUrl: '/ready' })).toBe(true);
    expect(isHealthcheckRequest({ url: '/', originalUrl: '/ready/details' })).toBe(false);
  });

  it('não deve ignorar outras rotas', () => {
    expect(isHealthcheckRequest({ url: '/', originalUrl: '/auth/login' })).toBe(false);
    expect(isHealthcheckRequest({ url: '/', originalUrl: '/' })).toBe(false);
  });

  it('não deve ignorar rotas que só começam com /health', () => {
    expect(isHealthcheckRequest({ url: '/', originalUrl: '/healthz' })).toBe(false);
    expect(isHealthcheckRequest({ url: '/', originalUrl: '/health/details' })).toBe(false);
  });

  it('não deve ignorar requisição sem URL', () => {
    expect(isHealthcheckRequest({ url: undefined })).toBe(false);
  });
});

describe('getLoggerConfig', () => {
  it('deve usar o filtro de healthcheck no log automático de requisições', () => {
    const { pinoHttp } = getLoggerConfig();

    expect(pinoHttp).toMatchObject({ autoLogging: { ignore: isHealthcheckRequest } });
  });

  /** Sobe uma app Nest sobre Fastify com o log real, faz as requisições e devolve as linhas gravadas. */
  async function logRequests(urls: string[]): Promise<string[]> {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback): void {
        lines.push(chunk.toString());
        callback();
      },
    });
    const pinoHttpOptions = getLoggerConfig().pinoHttp as Options;
    const moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.forRoot({ pinoHttp: [pinoHttpOptions, stream] })],
      controllers: [ProbeController],
    }).compile();
    const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    for (const url of urls) {
      await app.inject({ method: 'GET', url });
    }

    await app.close();

    return lines;
  }

  function readLoggedUrls(lines: string[]): string[] {
    return lines
      .map((line) => JSON.parse(line) as { req?: { url?: string } })
      .flatMap((entry) => (entry.req?.url ? [entry.req.url] : []));
  }

  // Integração com o middleware real: o defeito original só aparecia atrás do middie do Fastify, que reescreve req.url.
  it('não deve registrar o healthcheck numa app Nest sobre Fastify, e deve registrar as outras rotas', async () => {
    const lines = await logRequests(['/health', '/health?probe=coolify', '/ping']);

    expect(readLoggedUrls(lines)).toEqual(['/ping']);
  });

  it('deve registrar só o caminho, sem o RG ou o nome buscado na query string', async () => {
    const lines = await logRequests(['/ping?q=123456789', '/ping?page=1&name=Ana%20Souza']);

    expect(readLoggedUrls(lines)).toEqual(['/ping', '/ping']);
    expect(lines.join('')).not.toMatch(/123456789|Ana/);
  });
});
