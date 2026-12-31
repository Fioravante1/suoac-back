import { Injectable, Logger } from '@nestjs/common';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import { Prisma } from '../generated/prisma/client';
import type { SeatAssignment } from './interfaces/seat-assignment.interface';

/**
 * Quem recebe poltrona primeiro: por ordem de inscrição, ou agrupado por congregação (e, dentro
 * dela, por ordem de inscrição) quando o dia ganha ônibus.
 */
export type SeatQueueOrder = 'REGISTRATION' | 'CONGREGATION';

const QUEUE_ORDER_SQL: Record<SeatQueueOrder, Prisma.Sql> = {
  REGISTRATION: Prisma.sql`ep.created_at, ep.id`,
  CONGREGATION: Prisma.sql`lower(c.name), c.id, ep.created_at, ep.id`,
};

/**
 * Alocação de poltronas. Opera sempre dentro da transação de quem chama, que já travou o evento
 * (`lockEvent` ou `lockEventShared`).
 */
@Injectable()
export class SeatAllocationService {
  private readonly logger = new Logger(SeatAllocationService.name);

  constructor(private readonly auditRecorder: AuditRecorder) {}

  /**
   * Trava os dias, em ordem fixa, para que duas operações não disputem a mesma poltrona. Dispensável
   * para quem travou o evento com `lockEvent`, que já exclui todas as outras.
   */
  async lockDays(tx: Prisma.TransactionClient, dayIds: string[]): Promise<void> {
    await tx.$queryRaw`SELECT id FROM event_days WHERE id = ANY(${dayIds}::uuid[]) ORDER BY id FOR UPDATE`;
  }

  /**
   * Entrega as poltronas livres dos dias (menor ônibus, menor número) a quem está sem, na ordem
   * pedida. Quem já tem poltrona não é movido, quem não couber continua sem, e dia cancelado não
   * recebe ninguém. Atende os três casos: inscrição nova, vaga liberada e ônibus novo.
   *
   * É uma query só, para todos os dias: um envio de ônibus pode alocar centenas de pessoas, e uma
   * query por pessoa passaria do tempo limite da transação.
   */
  async fillFreeSeats(
    tx: Prisma.TransactionClient,
    dayIds: string[],
    order: SeatQueueOrder,
    userId: string,
  ): Promise<void> {
    const assignments = await tx.$queryRaw<SeatAssignment[]>`
      WITH free_seats AS (
        SELECT b.event_day_id, b.id AS bus_id, seat.number AS seat_number,
          row_number() OVER (PARTITION BY b.event_day_id ORDER BY b.number, seat.number) AS position
        FROM buses b
        CROSS JOIN LATERAL generate_series(1, b.capacity) AS seat(number)
        WHERE b.event_day_id = ANY(${dayIds}::uuid[])
          AND NOT EXISTS (
            SELECT 1 FROM event_passenger_days taken
            WHERE taken.bus_id = b.id AND taken.seat_number = seat.number
          )
      ),
      waiting AS (
        SELECT epd.id, epd.event_day_id,
          row_number() OVER (PARTITION BY epd.event_day_id ORDER BY ${QUEUE_ORDER_SQL[order]}) AS position
        FROM event_passenger_days epd
        JOIN event_days d ON d.id = epd.event_day_id AND d.status = 'ACTIVE'
        JOIN event_passengers ep ON ep.id = epd.event_passenger_id
        JOIN congregations c ON c.id = ep.congregation_id
        WHERE epd.event_day_id = ANY(${dayIds}::uuid[]) AND epd.bus_id IS NULL
      )
      UPDATE event_passenger_days target
      SET bus_id = free_seats.bus_id, seat_number = free_seats.seat_number
      FROM waiting
      JOIN free_seats ON free_seats.event_day_id = waiting.event_day_id AND free_seats.position = waiting.position
      WHERE target.id = waiting.id
      RETURNING target.id AS "eventPassengerDayId", target.event_passenger_id AS "eventPassengerId",
        target.event_day_id AS "eventDayId", target.bus_id AS "busId", target.seat_number AS "seatNumber"
    `;

    if (assignments.length === 0) {
      return;
    }

    await this.auditRecorder.recordMany(
      tx,
      assignments.map(({ eventPassengerDayId, ...seat }) => ({
        action: 'UPDATE',
        entity: 'EventPassengerDay',
        entityId: eventPassengerDayId,
        userId,
        oldValues: { busId: null, seatNumber: null },
        newValues: seat,
      })),
    );

    this.logger.log(`Poltronas alocadas — total=${assignments.length}, days=${dayIds.length}, order=${order}`);
  }
}
