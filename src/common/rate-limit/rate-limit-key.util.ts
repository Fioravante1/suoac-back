import * as crypto from 'crypto';
import { isIP } from 'net';
import type { FastifyRequest } from 'fastify';

export const BFF_SECRET_HEADER = 'x-bff-secret';
export const CLIENT_IP_HEADER = 'x-client-ip';

function readSingleHeader(value: string | string[] | undefined): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  return null;
}

function isMatchingSecret(provided: string, expected: string): boolean {
  const providedBuffer = Buffer.from(provided, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');

  if (providedBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}

/**
 * Monta o `keyGenerator` do `@fastify/rate-limit` (SUC-47).
 *
 * O frontend é um BFF e chama a API a partir do servidor Next: sem isso, todo
 * visitante chega com o IP de egresso da Vercel e divide o mesmo balde.
 *
 * O header `X-Client-IP` só é aceito quando acompanhado de `X-BFF-Secret`
 * igual a `BFF_SECRET` (comparação em tempo constante) e validado como IPv4/IPv6
 * por `net.isIP`. Qualquer chamada direta à API tentando forjar `X-Client-IP`
 * tem o header ignorado e cai no balde do próprio `request.ip`.
 */
export function buildRateLimitKeyGenerator(bffSecret: string | undefined): (request: FastifyRequest) => string {
  const configuredSecret = bffSecret?.trim() || null;

  return (request: FastifyRequest): string => {
    const fallback = `ip:${request.ip}`;

    if (!configuredSecret) {
      return fallback;
    }

    const providedSecret = readSingleHeader(request.headers[BFF_SECRET_HEADER]);
    if (!providedSecret || !isMatchingSecret(providedSecret, configuredSecret)) {
      return fallback;
    }

    const clientIp = readSingleHeader(request.headers[CLIENT_IP_HEADER]);
    if (!clientIp || isIP(clientIp) === 0) {
      return fallback;
    }

    return `bff:${clientIp}`;
  };
}
