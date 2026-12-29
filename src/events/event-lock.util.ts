import type { Prisma } from '../generated/prisma/client';

/**
 * Trava a linha do evento (`FOR UPDATE`) até o fim da transação: as operações que dependem do estado
 * do evento ou dos dias dele passam a ser uma por vez. O que foi lido antes do lock pode ter mudado e
 * precisa ser relido depois dele.
 */
export async function lockEvent(tx: Prisma.TransactionClient, eventId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM events WHERE id = ${eventId}::uuid FOR UPDATE`;
}

/**
 * Trava compartilhada do evento (`FOR SHARE`), para quem mexe em poltronas sem inscrever ninguém:
 * status, preço e dias do evento não mudam até o fim da transação, mas edições em dias diferentes
 * continuam em paralelo. Inscrição nova usa `lockEvent`, porque confere o RG no evento inteiro.
 *
 * A ordem das travas é sempre evento, inscrição e dias; na ordem inversa, acrescentar um dia ao
 * evento e inscrever ao mesmo tempo entrariam em deadlock.
 */
export async function lockEventShared(tx: Prisma.TransactionClient, eventId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM events WHERE id = ${eventId}::uuid FOR SHARE`;
}
