import type { FastifyRequest } from 'fastify';
import { BFF_SECRET_HEADER, CLIENT_IP_HEADER, buildRateLimitKeyGenerator } from './rate-limit-key.util';

const VALID_SECRET = 'segredo-compartilhado-bff-com-mais-de-32-caracteres';

function fakeRequest(headers: Record<string, string | string[] | undefined>, ip = '203.0.113.10'): FastifyRequest {
  return { ip, headers } as unknown as FastifyRequest;
}

describe('buildRateLimitKeyGenerator', () => {
  it('deve usar bff:<ip> quando X-BFF-Secret bate e X-Client-IP é IPv4 válido', () => {
    const keyGenerator = buildRateLimitKeyGenerator(VALID_SECRET);
    const key = keyGenerator(fakeRequest({ [BFF_SECRET_HEADER]: VALID_SECRET, [CLIENT_IP_HEADER]: '198.51.100.42' }));

    expect(key).toBe('bff:198.51.100.42');
  });

  it('deve aceitar IPv6 válido em X-Client-IP quando X-BFF-Secret bate', () => {
    const keyGenerator = buildRateLimitKeyGenerator(VALID_SECRET);
    const key = keyGenerator(fakeRequest({ [BFF_SECRET_HEADER]: VALID_SECRET, [CLIENT_IP_HEADER]: '2001:db8::1' }));

    expect(key).toBe('bff:2001:db8::1');
  });

  it('deve ignorar X-Client-IP e usar ip:<request.ip> quando X-BFF-Secret está ausente', () => {
    const keyGenerator = buildRateLimitKeyGenerator(VALID_SECRET);
    const key = keyGenerator(fakeRequest({ [CLIENT_IP_HEADER]: '198.51.100.42' }, '203.0.113.10'));

    expect(key).toBe('ip:203.0.113.10');
  });

  it('deve ignorar X-Client-IP quando X-BFF-Secret está incorreto', () => {
    const keyGenerator = buildRateLimitKeyGenerator(VALID_SECRET);
    const key = keyGenerator(
      fakeRequest({ [BFF_SECRET_HEADER]: 'segredo-errado', [CLIENT_IP_HEADER]: '198.51.100.42' }, '203.0.113.10'),
    );

    expect(key).toBe('ip:203.0.113.10');
  });

  it('deve ignorar X-Client-IP quando o valor não é um IP válido', () => {
    const keyGenerator = buildRateLimitKeyGenerator(VALID_SECRET);
    const key = keyGenerator(
      fakeRequest({ [BFF_SECRET_HEADER]: VALID_SECRET, [CLIENT_IP_HEADER]: 'nao-e-um-ip' }, '203.0.113.10'),
    );

    expect(key).toBe('ip:203.0.113.10');
  });

  it('deve ignorar X-Client-IP quando BFF_SECRET não está configurado na API', () => {
    const keyGenerator = buildRateLimitKeyGenerator(undefined);
    const key = keyGenerator(
      fakeRequest({ [BFF_SECRET_HEADER]: VALID_SECRET, [CLIENT_IP_HEADER]: '198.51.100.42' }, '203.0.113.10'),
    );

    expect(key).toBe('ip:203.0.113.10');
  });
});
