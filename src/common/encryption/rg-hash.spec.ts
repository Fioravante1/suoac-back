import { createHash, randomBytes } from 'crypto';
import { computeLegacyRgHash, computeRgHash } from './rg-hash';

describe('rg-hash', () => {
  const key = randomBytes(32);

  it('computeRgHash deve dar o mesmo índice para o mesmo RG e a mesma chave', () => {
    expect(computeRgHash(key, '12345678X')).toBe(computeRgHash(Buffer.from(key), '12345678X'));
  });

  it('computeRgHash deve dar índices diferentes para chaves diferentes', () => {
    expect(computeRgHash(key, '12345678X')).not.toBe(computeRgHash(randomBytes(32), '12345678X'));
  });

  it('computeLegacyRgHash deve ser o SHA-256 puro, sem chave', () => {
    expect(computeLegacyRgHash('12345678X')).toBe(createHash('sha256').update('12345678X').digest('hex'));
  });
});
