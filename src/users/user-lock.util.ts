import type { Prisma } from '../generated/prisma/client';

/**
 * Trava a conta (`FOR UPDATE`) até o fim da transação: o papel conferido é o mesmo que está gravado
 * na hora da escrita. O que foi lido antes da trava pode ter mudado e precisa ser relido depois dela.
 */
export async function lockUser(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
}
