import type { IncomingMessage } from 'http';
import * as crypto from 'crypto';
import type { Params } from 'nestjs-pino';
import { redactLogLine, redactRequestUrl } from './log-redaction.util';

const HEALTHCHECK_PATHS = ['/health', '/ready'];

/** O que o filtro de log lê da requisição. `originalUrl` é preenchido pelo middie, o middleware do Fastify. */
type RequestUrl = Pick<IncomingMessage, 'url'> & { originalUrl?: string };

/**
 * Diz se a requisição é de verificação automática (`/health`, que o Coolify chama a cada 10 s, e `/ready`), sem valor no
 * log. A falha do `/ready` é registrada pelo `ReadinessService`.
 *
 * Lê `originalUrl` antes de `url`: o Nest registra o middleware do pino-http no Fastify pelo middie, com o padrão
 * `*path`, e o middie remove de `req.url` o trecho casado enquanto o middleware roda. Ali o pino-http enxerga
 * `req.url === '/'`, e um filtro só por `url` nunca dispara.
 */
export function isHealthcheckRequest(req: RequestUrl): boolean {
  const url = req.originalUrl ?? req.url ?? '';
  const [path = ''] = url.split('?');
  return HEALTHCHECK_PATHS.includes(path);
}

export function getLoggerConfig(): Params {
  const isDevelopment = !process.env.NODE_ENV || process.env.NODE_ENV === 'development';
  const level = process.env.LOG_LEVEL ?? (isDevelopment ? 'debug' : 'info');

  return {
    pinoHttp: {
      level,
      ...(isDevelopment
        ? {
            transport: {
              target: 'pino-pretty',
              options: {
                colorize: true,
                singleLine: true,
                translateTime: 'SYS:HH:MM:ss.l',
                ignore: 'pid,hostname',
              },
            },
          }
        : {}),
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          // Top-level (logs manuais: this.logger.debug({ pepper }, 'msg'))
          'password',
          'passwordHash',
          'token',
          'accessToken',
          'refreshToken',
          'refreshTokenHash',
          'rg',
          'cpf',
          'pepper',
          'secret',
          // Nested (logs com objetos: this.logger.debug({ data: { pepper } }, 'msg'))
          '*.password',
          '*.passwordHash',
          '*.token',
          '*.accessToken',
          '*.refreshToken',
          '*.refreshTokenHash',
          '*.rg',
          '*.cpf',
          '*.pepper',
          '*.secret',
        ],
        censor: '[REDACTED]',
      },
      // O `redact` só alcança propriedades; isto cobre o texto de mensagens e de erros.
      hooks: { streamWrite: redactLogLine },
      genReqId: (req: IncomingMessage): string => {
        const existing = req.headers['x-request-id'];
        if (typeof existing === 'string' && existing.length > 0) {
          return existing;
        }
        return crypto.randomUUID();
      },
      serializers: {
        req: (req: { id?: string; method?: string; url?: string }) => ({
          id: req.id,
          method: req.method,
          // Sem a query string (nome e RG das buscas) e sem o token de convite, que vai no caminho.
          url: req.url === undefined ? undefined : redactRequestUrl(req.url),
        }),
        res: (res: { statusCode?: number }) => ({
          statusCode: res.statusCode,
        }),
      },
      autoLogging: {
        ignore: isHealthcheckRequest,
      },
    },
  };
}
