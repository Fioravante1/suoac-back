import type { PrismaClient } from '../../src/generated/prisma/client';

interface TableRow {
  tablename: string;
}

const SAFE_TEST_DATABASE = 'suoac_test';

/**
 * Limpa todas as tabelas de dados do banco de teste entre casos, preservando o
 * histórico de migrations do Prisma. Aborta se a conexão não estiver no banco
 * `suoac_test`, para nunca truncar outro ambiente por engano.
 */
export async function truncateAllTables(prisma: PrismaClient): Promise<void> {
  const [{ current_database: databaseName }] = await prisma.$queryRaw<[{ current_database: string }]>`
    SELECT current_database()
  `;

  if (databaseName !== SAFE_TEST_DATABASE) {
    throw new Error(`Recusando truncar banco "${databaseName}": esperado "${SAFE_TEST_DATABASE}".`);
  }

  const tables = await prisma.$queryRaw<TableRow[]>`
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
      AND tablename <> '_prisma_migrations'
  `;

  if (tables.length === 0) {
    return;
  }

  const quotedNames = tables.map(({ tablename }) => `"public"."${tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${quotedNames} RESTART IDENTITY CASCADE`);
}
