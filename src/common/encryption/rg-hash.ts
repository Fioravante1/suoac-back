import { createHmac } from 'crypto';
import { ENCRYPTION_CONFIG } from './encryption.constants';

/**
 * Índice de busca do RG: HMAC-SHA256 do RG normalizado. Função pura, usada pela API
 * (`EncryptionService.hash`) e pelo seed, para que os dois nunca divirjam.
 */
export function computeRgHash(key: Buffer, normalizedRg: string): string {
  return createHmac(ENCRYPTION_CONFIG.HMAC_ALGORITHM, key).update(normalizedRg).digest('hex');
}
