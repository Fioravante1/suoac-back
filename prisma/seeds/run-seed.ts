import type { PrismaClient } from '../../src/generated/prisma/client';
import { type SeedContext, seedCommon } from './common';
import { seedDev } from './dev';
import { readAdminCredentials, seedProd } from './prod';
import { assertLocalDatabase, requireEnv, requirePasswordEnv } from './seed-env';
import { seedStaging } from './staging';

type EnvironmentSeed = (prisma: PrismaClient, context: SeedContext) => Promise<void>;

/** Valida tudo o que o ambiente exige e devolve o seed dele, ainda sem tocar no banco. */
function prepareEnvironmentSeed(env: string, databaseUrl: string): EnvironmentSeed {
  switch (env) {
    case 'production': {
      requireEnv('PASSWORD_PEPPER');
      const credentials = readAdminCredentials();
      return (prisma, context) => seedProd(prisma, context, credentials);
    }
    case 'staging': {
      ['PASSWORD_PEPPER', 'ENCRYPTION_KEY', 'RG_HASH_KEY'].forEach(requireEnv);
      const password = requirePasswordEnv('STAGING_SEED_PASSWORD');
      return (prisma, context) => seedStaging(prisma, context, password);
    }
    case 'development':
    case 'test':
      assertLocalDatabase(databaseUrl);
      return seedDev;
    default:
      throw new Error(`NODE_ENV inválido para o seed: "${env}".`);
  }
}

/** A preparação vem antes do `seedCommon`, que já grava: variável faltando não pode deixar o banco pela metade. */
export async function runSeed(prisma: PrismaClient, env: string, databaseUrl: string): Promise<void> {
  const seedEnvironment = prepareEnvironmentSeed(env, databaseUrl);

  console.log(`Running seed for environment: ${env}\n`);

  const context = await seedCommon(prisma);
  await seedEnvironment(prisma, context);
}
