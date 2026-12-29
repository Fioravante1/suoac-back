import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { Prisma } from '../generated/prisma/client';
import { EventStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { EVENT_TIMEZONE, startOfTodayInEventTimezone, subtractCalendarYears } from './event-calendar.util';
import type { EventRetentionPurgeResult } from './interfaces/event-retention-purge-result.interface';

const RETENTION_YEARS = 2;
const PURGE_JOB_NAME = 'event-retention-purge';

interface PurgeCandidate {
  id: string;
  status: EventStatus;
  circuitId: string;
}

/**
 * Rotina de retenção de dados de eventos (SUC-78 / Privacidade SUC-45).
 *
 * A política de privacidade declara que os dados de um evento são mantidos por 2 anos,
 * enquanto o cadastro dos irmãos (`Passenger`) e dos usuários (`User`) permanece na base.
 *
 * Remoção física do `Event` dispara `onDelete: Cascade` no PostgreSQL, removendo
 * `EventDay`, `Bus`, `EventPassenger`, `EventPassengerDay`, `Payment`, `Expense` e
 * `CongregationEventStatus` sem tocar em `Passenger` nem em `User`.
 *
 * Critérios de elegibilidade:
 * - `FINISHED`: possui ao menos um `EventDay` e nenhum dia com `date >= cutoffDate`
 *   (último dia encerrado há mais de 2 anos no calendário de `America/Sao_Paulo`).
 * - `CANCELLED`: `cancelledAt < cutoffInstant`, ou (em eventos cancelados legados sem
 *   `cancelledAt`) `updatedAt < cutoffInstant`.
 * - `DRAFT`, `OPEN` e `CLOSED`: nunca são tocados.
 */
@Injectable()
export class EventRetentionService {
  private readonly logger = new Logger(EventRetentionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
  ) {}

  @Cron('0 3 * * *', { name: PURGE_JOB_NAME, timeZone: EVENT_TIMEZONE })
  async handleCron(): Promise<void> {
    try {
      const result = await this.purgeExpiredEvents();
      this.logger.debug(
        `Purga de retenção de eventos executada — removidos=${result.purged} ` +
          `(finalizados=${result.finished}, cancelados=${result.cancelled})`,
      );
    } catch (err: unknown) {
      this.logger.error({ err }, 'Falha ao executar purga de retenção de eventos');
    }
  }

  /**
   * Remove eventos cujo período de retenção de 2 anos já expirou.
   *
   * @param now Momento de referência (injetável para testes).
   */
  async purgeExpiredEvents(now: Date = new Date()): Promise<EventRetentionPurgeResult> {
    const todayStart = startOfTodayInEventTimezone(now);
    const cutoffDate = subtractCalendarYears(todayStart, RETENTION_YEARS);
    const cutoffInstant = subtractCalendarYears(now, RETENTION_YEARS);

    const candidates = await this.prisma.client.event.findMany({
      where: {
        OR: [
          {
            status: EventStatus.FINISHED,
            eventDays: { some: {} },
            NOT: { eventDays: { some: { date: { gte: cutoffDate } } } },
          },
          {
            status: EventStatus.CANCELLED,
            OR: [{ cancelledAt: { lt: cutoffInstant } }, { cancelledAt: null, updatedAt: { lt: cutoffInstant } }],
          },
        ],
      },
      select: { id: true, status: true, circuitId: true },
    });

    if (candidates.length === 0) {
      return { purged: 0, finished: 0, cancelled: 0 };
    }

    const purgedEvents = await this.prisma.client.$transaction(async (tx: Prisma.TransactionClient) => {
      const removed: PurgeCandidate[] = [];

      for (const candidate of candidates) {
        const { count } = await tx.event.deleteMany({
          where: { id: candidate.id, status: candidate.status },
        });

        if (count === 1) {
          removed.push(candidate);
        }
      }

      if (removed.length === 0) {
        return removed;
      }

      await tx.auditLog.createMany({
        data: removed.map((event) =>
          this.auditLogService.buildCreateData('DELETE', 'Event', event.id, null, {
            oldValues: { status: event.status, circuitId: event.circuitId },
            newValues: null,
            actor: { type: 'SYSTEM', job: PURGE_JOB_NAME, retentionYears: RETENTION_YEARS },
          }),
        ),
      });

      return removed;
    });

    for (const event of purgedEvents) {
      this.logger.warn(
        `Evento purgado por retenção de ${RETENTION_YEARS} anos — id=${event.id}, ` +
          `status=${event.status}, circuitId=${event.circuitId}`,
      );
    }

    const finished = purgedEvents.filter((event) => event.status === EventStatus.FINISHED).length;
    const cancelled = purgedEvents.filter((event) => event.status === EventStatus.CANCELLED).length;

    return { purged: purgedEvents.length, finished, cancelled };
  }
}
