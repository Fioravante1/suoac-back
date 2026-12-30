import { Writable } from 'stream';
import { Controller, Get, Logger as NestLogger } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { Logger, LoggerModule } from 'nestjs-pino';
import type { Options } from 'pino-http';
import { InvitationsController } from '../../invitations/invitations.controller';
import { InvitationsService } from '../../invitations/invitations.service';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import { getLoggerConfig, isHealthcheckRequest } from './logger.config';

const TOKEN = 'a1b2c3d4'.repeat(8);

@Controller()
class ProbeController {
  private readonly logger = new NestLogger(ProbeController.name);

  @Get('health')
  health(): { status: string } {
    return { status: 'ok' };
  }

  @Get('ping')
  ping(): { status: string } {
    return { status: 'ok' };
  }

  @Get('logs')
  logs(): { status: string } {
    this.logger.warn('Mensagem com ana@exemplo.com');
    this.logger.error({ err: new Error('Recusado para bia@exemplo.com') }, 'Falha no envio');
    return { status: 'ok' };
  }

  @Get('failure')
  failure(): never {
    throw new Error(`Falha em /invitations/${TOKEN} para caio@exemplo.com`);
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
  async function logRequests(urls: string[], method: 'GET' | 'POST' = 'GET'): Promise<string[]> {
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
      controllers: [ProbeController, InvitationsController],
      providers: [
        {
          provide: InvitationsService,
          useValue: { findByToken: jest.fn(), accept: jest.fn(), decline: jest.fn(), requestRenewal: jest.fn() },
        },
      ],
    }).compile();
    const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useLogger(app.get(Logger));
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    for (const url of urls) {
      await app.inject({ method, url });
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

  it('não deve gravar o token ao consultar o convite, nem em variações do caminho', async () => {
    const lines = await logRequests([
      `/invitations/${TOKEN}`,
      `/invitations/${TOKEN}?from=email`,
      `/invitations/${TOKEN}/`,
      `/INVITATIONS/${TOKEN}`,
      `/%69nvitations/${TOKEN}`,
      `/invitations/${TOKEN}/rota-inexistente`,
    ]);

    expect(readLoggedUrls(lines)).toHaveLength(6);
    expect(lines.join('')).not.toMatch(new RegExp(TOKEN, 'i'));
  });

  it('não deve gravar o token nas ações do convite, e deve manter o nome da ação', async () => {
    const actions = ['acceptances', 'declines', 'renewal-requests'];
    const lines = await logRequests(
      actions.map((action) => `/invitations/${TOKEN}/${action}`),
      'POST',
    );

    expect(readLoggedUrls(lines)).toEqual(actions.map((action) => `/invitations/[REDACTED]/${action}`));
    expect(lines.join('')).not.toContain(TOKEN);
  });

  it('não deve gravar e-mail em mensagem nem em erro registrado', async () => {
    const output = (await logRequests(['/logs'])).join('');

    expect(output).toContain('Mensagem com [REDACTED]');
    expect(output).toContain('Recusado para [REDACTED]');
    expect(output).not.toContain('@exemplo.com');
  });

  it('não deve gravar token nem e-mail na pilha do erro inesperado', async () => {
    const output = (await logRequests(['/failure'])).join('');

    expect(output).toContain('Falha em /invitations/[REDACTED] para [REDACTED]');
    expect(output).not.toMatch(new RegExp(`${TOKEN}|@exemplo\\.com`));
  });
});
