import { composeEventTitle } from '../events/event-type.util';
import type { Prisma } from '../generated/prisma/client';
import type { EventType } from '../generated/prisma/enums';

/** Aceita tanto o cliente quanto a transação. */
export type PrismaClientLike = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** Evento mais recente em que o passageiro foi inscrito. */
export interface PassengerLastEventSummary {
  id: string;
  title: string;
  /** Data do primeiro dia do evento, AAAA-MM-DD. */
  startDate: string;
}

interface LastEventRow {
  passengerId: string;
  id: string;
  title: string;
  type: EventType;
  startDate: string;
}

/**
 * Último evento de cada passageiro, pela data do primeiro dia, numa consulta só. Quem nunca foi
 * inscrito fica fora do mapa. Não contam os eventos cancelados nem `excludeEventId`, o evento que está
 * sendo preenchido.
 */
export async function findLastEventsByPassengerIds(
  prisma: PrismaClientLike,
  passengerIds: readonly string[],
  excludeEventId: string,
): Promise<Map<string, PassengerLastEventSummary>> {
  if (passengerIds.length === 0) {
    return new Map();
  }

  const rows = await prisma.$queryRaw<LastEventRow[]>`
    SELECT DISTINCT ON (enrollment.passenger_id)
      enrollment.passenger_id AS "passengerId",
      event.id,
      event.title,
      event.type,
      to_char(first_day.start_date, 'YYYY-MM-DD') AS "startDate"
    FROM event_passengers enrollment
    JOIN events event ON event.id = enrollment.event_id
    JOIN (
      SELECT event_id, MIN(event_days.date) AS start_date
      FROM event_days
      GROUP BY event_id
    ) first_day ON first_day.event_id = event.id
    WHERE enrollment.passenger_id = ANY(${[...passengerIds]}::uuid[])
      AND event.id <> ${excludeEventId}::uuid
      AND event.status <> 'CANCELLED'
    ORDER BY enrollment.passenger_id, first_day.start_date DESC, event.id DESC
  `;

  return new Map(
    rows.map(({ passengerId, id, title, type, startDate }) => [
      passengerId,
      { id, title: composeEventTitle(type, title), startDate },
    ]),
  );
}
