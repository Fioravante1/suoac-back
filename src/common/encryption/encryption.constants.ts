export const ENCRYPTION_CONFIG = {
  ALGORITHM: 'aes-256-gcm',
  IV_LENGTH: 12, // 96-bit IV (recomendado para GCM)
  AUTH_TAG_LENGTH: 16, // 128-bit authentication tag
  KEY_LENGTH: 32, // 256-bit key
  HMAC_ALGORITHM: 'sha256', // índice do RG: HMAC-SHA256 com RG_HASH_KEY
} as const;

/** Chave de 32 bytes em hexadecimal (64 caracteres). `Buffer.from(..., 'hex')` ignora o que não for hex em silêncio. */
export const HEX_KEY_PATTERN = new RegExp(`^[0-9a-fA-F]{${ENCRYPTION_CONFIG.KEY_LENGTH * 2}}$`);
