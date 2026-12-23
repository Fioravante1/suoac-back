import type { Prisma } from '../generated/prisma/client';

/**
 * Trava a linha do evento (`FOR UPDATE`) até o fim da transação: as operações que dependem do estado
 * do evento ou dos dias dele passam a ser uma por vez. O que foi lido antes do lock pode ter mudado e
 * precisa ser relido depois dele.
 */
export async function lockEvent(tx: Prisma.TransactionClient, eventId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM events WHERE id = ${eventId}::uuid FOR UPDATE`;
}
