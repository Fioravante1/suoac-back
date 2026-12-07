import { createHash, createHmac } from 'crypto';
import { ENCRYPTION_CONFIG } from './encryption.constants';

/**
 * Índice de busca do RG: HMAC-SHA256 do RG normalizado. Função pura, usada pela API
 * (`EncryptionService.hash`) e pelo seed, para que os dois nunca divirjam.
 */
export function computeRgHash(key: Buffer, normalizedRg: string): string {
  return createHmac(ENCRYPTION_CONFIG.HMAC_ALGORITHM, key).update(normalizedRg).digest('hex');
}

// Transição SUC-94 (sai na contração): índice antigo (SHA-256 sem chave), que ainda
// existe nos registros não recalculados.
export function computeLegacyRgHash(normalizedRg: string): string {
  return createHash('sha256').update(normalizedRg).digest('hex');
}
