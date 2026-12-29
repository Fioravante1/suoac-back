import type { Prisma } from '../generated/prisma/client';

/**
 * Libera as poltronas de dias cancelados, sem passar a vaga para ninguém: o ônibus daquele dia não
 * vai sair. Quem chama já alterou ou travou a linha do evento na mesma transação.
 */
export function releaseSeats(
  client: Pick<Prisma.TransactionClient, 'eventPassengerDay'>,
  where: Prisma.EventPassengerDayWhereInput,
): Prisma.PrismaPromise<Prisma.BatchPayload> {
  return client.eventPassengerDay.updateMany({
    where: { ...where, busId: { not: null } },
    data: { busId: null, seatNumber: null },
  });
}
