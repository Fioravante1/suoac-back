import type { Prisma } from '../generated/prisma/client';

/**
 * Trava a inscrição (`FOR UPDATE`) até o fim da transação, contra outra edição, remoção ou pagamento.
 * Total e valor pago lidos antes da trava podem ter mudado e precisam ser relidos depois dela.
 */
export async function lockEventPassenger(tx: Prisma.TransactionClient, eventPassengerId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM event_passengers WHERE id = ${eventPassengerId}::uuid FOR UPDATE`;
}
