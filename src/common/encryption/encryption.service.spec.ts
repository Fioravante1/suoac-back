import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { createHash, createHmac, randomBytes } from 'crypto';
import { ENCRYPTION_CONFIG } from './encryption.constants';
import { EncryptionService } from './encryption.service';

const randomKey = (): string => randomBytes(ENCRYPTION_CONFIG.KEY_LENGTH).toString('hex');

const TEST_KEY = randomKey();
const TEST_RG_HASH_KEY = randomKey();

// `rgHashKey: null` representa a variável ausente; omitir o argumento usa a chave padrão dos testes.
function buildConfigService(
  encryptionKey: string | undefined,
  rgHashKey: string | null = TEST_RG_HASH_KEY,
): Partial<ConfigService> {
  const values: Record<string, string | undefined> = {
    ENCRYPTION_KEY: encryptionKey,
    RG_HASH_KEY: rgHashKey ?? undefined,
  };
  return {
    get: jest.fn((name: string) => values[name]),
  };
}

async function buildService(config: Partial<ConfigService>): Promise<EncryptionService> {
  const module = await Test.createTestingModule({
    providers: [EncryptionService, { provide: ConfigService, useValue: config }],
  }).compile();
  return module.get(EncryptionService);
}

describe('EncryptionService', () => {
  let service: EncryptionService;

  beforeEach(async () => {
    service = await buildService(buildConfigService(TEST_KEY));
  });

  // ── encrypt / decrypt ─────────────────────────────────────────
  describe('encrypt / decrypt', () => {
    it('deve criptografar e descriptografar corretamente (roundtrip)', () => {
      const plaintext = '12345678X';

      const encrypted = service.encrypt(plaintext);
      const decrypted = service.decrypt(encrypted);

      expect(decrypted).toBe(plaintext);
    });

    it('deve gerar ciphertexts diferentes para o mesmo plaintext (IV aleatorio)', () => {
      const plaintext = '12345678X';

      const encrypted1 = service.encrypt(plaintext);
      const encrypted2 = service.encrypt(plaintext);

      expect(encrypted1).not.toBe(encrypted2);
    });

    it('deve funcionar com strings vazias', () => {
      const encrypted = service.encrypt('');
      const decrypted = service.decrypt(encrypted);

      expect(decrypted).toBe('');
    });

    it('deve funcionar com caracteres especiais e acentos', () => {
      const plaintext = 'José da Silva — RG: 12.345.678-X';

      const encrypted = service.encrypt(plaintext);
      const decrypted = service.decrypt(encrypted);

      expect(decrypted).toBe(plaintext);
    });

    it('deve lancar erro ao descriptografar dados corrompidos', () => {
      const encrypted = service.encrypt('12345678X');
      const corrupted = encrypted.slice(0, -4) + 'XXXX';

      expect(() => service.decrypt(corrupted)).toThrow();
    });

    it('deve lancar erro ao descriptografar com chave diferente', async () => {
      const encrypted = service.encrypt('12345678X');

      const otherKey = randomKey();
      const otherService = await buildService(buildConfigService(otherKey));

      expect(() => otherService.decrypt(encrypted)).toThrow();
    });
  });

  // ── hash ──────────────────────────────────────────────────────
  describe('hash', () => {
    it('deve retornar HMAC-SHA256 deterministico (hex 64 chars)', () => {
      const hash = service.hash('12345678X');

      expect(hash).toHaveLength(64);
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('deve ser o HMAC-SHA256 do RG com a RG_HASH_KEY', () => {
      const expected = createHmac('sha256', Buffer.from(TEST_RG_HASH_KEY, 'hex')).update('12345678X').digest('hex');

      expect(service.hash('12345678X')).toBe(expected);
    });

    it('deve retornar o mesmo hash para o mesmo input e a mesma chave', async () => {
      const otherInstance = await buildService(buildConfigService(TEST_KEY));

      expect(service.hash('12345678X')).toBe(otherInstance.hash('12345678X'));
    });

    it('deve retornar hashes diferentes para inputs diferentes', () => {
      const hash1 = service.hash('12345678X');
      const hash2 = service.hash('98765432Y');

      expect(hash1).not.toBe(hash2);
    });

    it('deve retornar hashes diferentes para chaves RG_HASH_KEY diferentes', async () => {
      const otherKeyService = await buildService(buildConfigService(TEST_KEY, randomKey()));

      expect(otherKeyService.hash('12345678X')).not.toBe(service.hash('12345678X'));
    });

    it('não deve depender da ENCRYPTION_KEY', async () => {
      const otherEncryptionKeyService = await buildService(buildConfigService(randomKey()));

      expect(otherEncryptionKeyService.hash('12345678X')).toBe(service.hash('12345678X'));
    });

    it('deve diferir do SHA-256 puro do mesmo valor', () => {
      const plainSha256 = createHash('sha256').update('12345678X').digest('hex');

      expect(service.hash('12345678X')).not.toBe(plainSha256);
    });
  });

  // ── rgHashCandidates (transição SUC-94) ───────────────────────
  describe('rgHashCandidates', () => {
    it('deve devolver o HMAC e o SHA-256 puro, nessa ordem', () => {
      const legacy = createHash('sha256').update('12345678X').digest('hex');

      expect(service.rgHashCandidates('12345678X')).toEqual([service.hash('12345678X'), legacy]);
    });
  });

  // ── constructor ───────────────────────────────────────────────
  describe('constructor', () => {
    it('deve lancar erro se ENCRYPTION_KEY nao estiver definida', async () => {
      await expect(buildService(buildConfigService(undefined))).rejects.toThrow(
        'ENCRYPTION_KEY environment variable is not set',
      );
    });

    it('deve lancar erro se ENCRYPTION_KEY tiver tamanho incorreto', async () => {
      await expect(buildService(buildConfigService('abcd1234'))).rejects.toThrow(
        `ENCRYPTION_KEY must be exactly ${ENCRYPTION_CONFIG.KEY_LENGTH} bytes`,
      );
    });

    it('deve lancar erro se RG_HASH_KEY nao estiver definida', async () => {
      await expect(buildService(buildConfigService(TEST_KEY, null))).rejects.toThrow(
        'RG_HASH_KEY environment variable is not set',
      );
    });

    it('deve lancar erro se RG_HASH_KEY tiver tamanho incorreto', async () => {
      await expect(buildService(buildConfigService(TEST_KEY, 'abcd1234'))).rejects.toThrow(
        `RG_HASH_KEY must be exactly ${ENCRYPTION_CONFIG.KEY_LENGTH} bytes`,
      );
    });

    it('deve lancar erro se RG_HASH_KEY tiver caracteres nao hexadecimais', async () => {
      await expect(buildService(buildConfigService(TEST_KEY, 'z'.repeat(64)))).rejects.toThrow(
        'RG_HASH_KEY must be exactly',
      );
    });

    it('deve lancar erro se RG_HASH_KEY for igual a ENCRYPTION_KEY', async () => {
      await expect(buildService(buildConfigService(TEST_KEY, TEST_KEY.toUpperCase()))).rejects.toThrow(
        'RG_HASH_KEY must be different from ENCRYPTION_KEY',
      );
    });
  });
});
