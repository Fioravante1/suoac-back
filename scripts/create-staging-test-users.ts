/**
 * Script pontual: cria 3 usuários de teste no banco de STAGING para validar o fluxo de
 * troca de senha obrigatória no primeiro acesso (mustChangePassword=true).
 *
 * Idempotente (upsert por email). NÃO mexe nos demais usuários.
 *
 * Exige STAGING_SEED_PASSWORD e o PASSWORD_PEPPER de staging, lidos de .env.staging:
 *   NODE_ENV=staging DOTENV_CONFIG_PATH=.env.staging \
 *     npx ts-node -r dotenv/config scripts/create-staging-test-users.ts
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { resolveSeedDatabaseUrl } from '../prisma/seeds/seed-env';
import { seedStagingTestUsers } from '../prisma/seeds/staging-test-users';
import { PrismaClient } from '../src/generated/prisma/client';

async function main(): Promise<void> {
  const prisma = new PrismaClient({ adapter: new PrismaPg(resolveSeedDatabaseUrl()) });

  try {
    await seedStagingTestUsers(prisma, process.env.NODE_ENV);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
