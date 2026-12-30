import type { PrismaClient } from '../../src/generated/prisma/client';

/**
 * Cópia das tabelas do banco de teste para devolver o cenário ao estado inicial depois de um caso que
 * grava. É bem mais barato que truncar e semear de novo, e mantém as sessões dos tokens já emitidos.
 *
 * Tire a cópia só depois de `truncateAllTables`, que recusa qualquer banco que não seja o de teste.
 */
export async function takeSnapshot(prisma: PrismaClient): Promise<void> {
  await dropSnapshot(prisma);
  await prisma.$executeRaw`
    DO $$
    DECLARE table_name text;
    BEGIN
      CREATE SCHEMA matrix_snapshot;
      FOR table_name IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
      LOOP
        EXECUTE format('CREATE TABLE matrix_snapshot.%1$I AS TABLE public.%1$I', table_name);
      END LOOP;
    END $$
  `;
}

/** As chaves estrangeiras ficam suspensas só nesta transação: a cópia já era consistente. */
export async function restoreSnapshot(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRaw`
    DO $$
    DECLARE table_name text;
    BEGIN
      PERFORM set_config('session_replication_role', 'replica', true);
      FOR table_name IN SELECT tablename FROM pg_tables WHERE schemaname = 'matrix_snapshot'
      LOOP
        EXECUTE format('DELETE FROM public.%I', table_name);
        EXECUTE format('INSERT INTO public.%1$I SELECT * FROM matrix_snapshot.%1$I', table_name);
      END LOOP;
    END $$
  `;
}

export async function dropSnapshot(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRaw`DROP SCHEMA IF EXISTS matrix_snapshot CASCADE`;
}

/** Conteúdo do banco inteiro num hash: se nada foi gravado, ele não muda. */
export async function databaseFingerprint(prisma: PrismaClient): Promise<string> {
  const tables = await prisma.$queryRaw<{ name: string }[]>`
    SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
  `;
  const hashes = tables.map(({ name }) => `(SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) FROM "${name}" t)`);
  const [row] = await prisma.$queryRawUnsafe<{ fingerprint: string }[]>(
    `SELECT concat_ws('-', ${hashes.join(', ')}) AS fingerprint`,
  );

  return row?.fingerprint ?? '';
}
