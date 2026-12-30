import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { runSeed } from './seeds/run-seed';
import { resolveSeedDatabaseUrl } from './seeds/seed-env';

async function main(): Promise<void> {
  const databaseUrl = resolveSeedDatabaseUrl();
  const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });

  try {
    await runSeed(prisma, process.env.NODE_ENV ?? 'development', databaseUrl);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
