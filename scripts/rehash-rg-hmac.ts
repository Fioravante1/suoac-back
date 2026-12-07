/**
 * SUC-94: recalcula `passengers.rg_hash` de SHA-256 puro para HMAC-SHA256 (RG_HASH_KEY).
 *
 * Decifra o RG de cada passageiro (ENCRYPTION_KEY) e grava o novo índice, tudo numa
 * transação: qualquer falha desfaz o conjunto. A criptografia é a mesma da API
 * (`EncryptionService`), então o índice gravado aqui é o que a busca vai procurar.
 *
 * Uso (carrega .env, .env.test, .env.staging ou .env.production pelo NODE_ENV):
 *   NODE_ENV=staging npx ts-node scripts/rehash-rg-hmac.ts --dry-run   # só relata
 *   NODE_ENV=staging npx ts-node scripts/rehash-rg-hmac.ts --apply     # grava
 *   NODE_ENV=staging npx ts-node scripts/rehash-rg-hmac.ts --verify    # confere (exit 1 se divergir)
 *
 * Exige exatamente um modo: sem flag, ou com mais de uma, mostra o uso e sai com código 1.
 *
 * Conecta por DIRECT_URL ?? DATABASE_URL (sem o pooler do Neon). Nunca imprime RG,
 * hash nem chave: só contagens e ids.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { ConfigService } from '@nestjs/config';
import { config } from 'dotenv';
import { EncryptionService } from '../src/common/encryption/encryption.service';
import {
  RehashCollisionError,
  RehashDecryptionError,
  RehashVerificationError,
  parseRehashMode,
  rehashPassengersRg,
  type RehashMode,
} from '../src/common/encryption/rehash-rg-hmac';
import { PrismaClient } from '../src/generated/prisma/client';

const ENV_FILE_MAP: Record<string, string> = {
  development: '.env',
  test: '.env.test',
  staging: '.env.staging',
  production: '.env.production',
};

function loadEnv(): void {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const envFile = ENV_FILE_MAP[nodeEnv];

  if (!envFile) {
    throw new Error(`NODE_ENV inválido: "${nodeEnv}". Valores aceitos: ${Object.keys(ENV_FILE_MAP).join(', ')}`);
  }

  config({ path: envFile });
  console.info(`Variáveis carregadas de ${envFile} (NODE_ENV=${nodeEnv})`);
}

function describeFailure(error: unknown): string {
  if (error instanceof RehashDecryptionError || error instanceof RehashCollisionError) {
    return `${error.message}. Nada foi gravado.`;
  }
  if (error instanceof RehashVerificationError) {
    return `${error.message}. Rode com --apply para recalcular.`;
  }
  return error instanceof Error ? `${error.name}: ${error.message}` : 'Erro desconhecido';
}

async function main(): Promise<void> {
  const mode = parseRehashMode(process.argv.slice(2));
  loadEnv();

  const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DIRECT_URL/DATABASE_URL ausente — confira o arquivo .env carregado.');
  }

  // Valida as duas chaves (formato, presença e independência) com o mesmo código da API.
  const encryption = new EncryptionService(new ConfigService());
  const prisma = new PrismaClient({ adapter: new PrismaPg(connectionString) });

  try {
    console.info(`Modo: ${mode}`);
    const result = await rehashPassengersRg(prisma, encryption, mode);

    console.info(`Passageiros lidos: ${result.total}`);
    console.info(`Já com HMAC: ${result.alreadyCurrent}`);
    console.info(`Com índice antigo: ${result.outdated}`);

    const closing: Record<RehashMode, string> = {
      apply: `Atualizados: ${result.outdated}`,
      'dry-run': 'Dry-run: nenhuma alteração foi gravada.',
      verify: 'Verificação OK: todos os índices conferem.',
    };
    console.info(closing[mode]);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(describeFailure(error));
  process.exit(1);
});
