import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { ENCRYPTION_CONFIG, HEX_KEY_PATTERN } from './encryption.constants';
import { computeLegacyRgHash, computeRgHash } from './rg-hash';

@Injectable()
export class EncryptionService {
  private readonly key: Buffer;
  private readonly hashKey: Buffer;

  constructor(private readonly config: ConfigService) {
    this.key = this.loadHexKey('ENCRYPTION_KEY');
    this.hashKey = this.loadHexKey('RG_HASH_KEY');

    // Com a mesma chave, o vazamento de uma entregaria as duas defesas (cifra e índice do RG).
    if (this.key.equals(this.hashKey)) {
      throw new Error('RG_HASH_KEY must be different from ENCRYPTION_KEY');
    }
  }

  private loadHexKey(name: string): Buffer {
    const keyHex = this.config.get<string>(name);
    if (!keyHex) {
      throw new Error(`${name} environment variable is not set`);
    }

    // Buffer.from(..., 'hex') descarta caracteres não hexadecimais em silêncio; a regex fecha essa brecha.
    if (!HEX_KEY_PATTERN.test(keyHex)) {
      throw new Error(
        `${name} must be exactly ${ENCRYPTION_CONFIG.KEY_LENGTH} bytes (${ENCRYPTION_CONFIG.KEY_LENGTH * 2} hex chars)`,
      );
    }

    return Buffer.from(keyHex, 'hex');
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(ENCRYPTION_CONFIG.IV_LENGTH);
    const cipher = createCipheriv(ENCRYPTION_CONFIG.ALGORITHM, this.key, iv, {
      authTagLength: ENCRYPTION_CONFIG.AUTH_TAG_LENGTH,
    });

    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf-8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    // Formato: base64(IV || authTag || ciphertext)
    return Buffer.concat([iv, authTag, encrypted]).toString('base64');
  }

  decrypt(ciphertext: string): string {
    const data = Buffer.from(ciphertext, 'base64');

    const iv = data.subarray(0, ENCRYPTION_CONFIG.IV_LENGTH);
    const authTag = data.subarray(
      ENCRYPTION_CONFIG.IV_LENGTH,
      ENCRYPTION_CONFIG.IV_LENGTH + ENCRYPTION_CONFIG.AUTH_TAG_LENGTH,
    );
    const encrypted = data.subarray(ENCRYPTION_CONFIG.IV_LENGTH + ENCRYPTION_CONFIG.AUTH_TAG_LENGTH);

    const decipher = createDecipheriv(ENCRYPTION_CONFIG.ALGORITHM, this.key, iv, {
      authTagLength: ENCRYPTION_CONFIG.AUTH_TAG_LENGTH,
    });
    decipher.setAuthTag(authTag);

    return decipher.update(encrypted, undefined, 'utf-8') + decipher.final('utf-8');
  }

  /** Índice gravado em `passengers.rg_hash`: sempre o HMAC. */
  hash(plaintext: string): string {
    return computeRgHash(this.hashKey, plaintext);
  }

  /**
   * Índices aceitos na busca por RG: o HMAC e o SHA-256 antigo, porque entre o deploy e o recálculo
   * (`scripts/rehash-rg-hmac.ts`) há registros nos dois formatos. Só para consulta, nunca para gravar.
   * Transição SUC-94 (sai na contração).
   */
  rgHashCandidates(normalizedRg: string): string[] {
    return [this.hash(normalizedRg), computeLegacyRgHash(normalizedRg)];
  }
}
