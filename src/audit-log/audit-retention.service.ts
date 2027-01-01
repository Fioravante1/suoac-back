import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { EVENT_TIMEZONE, subtractCalendarYears } from '../events/event-calendar.util';
import { PrismaService } from '../prisma/prisma.service';

/** O mesmo prazo dos eventos (`event-retention.service.ts`). */
const AUDIT_RETENTION_YEARS = 2;
/** Apagar em lotes evita uma transação longa, com travas em muitas linhas, na primeira limpeza grande. */
const PURGE_BATCH_SIZE = 1000;

/** Apaga os registros de auditoria com mais de 2 anos. */
@Injectable()
export class AuditRetentionService {
  private readonly logger = new Logger(AuditRetentionService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Depois da purga de eventos das 3h, que também grava na auditoria. */
  @Cron('30 3 * * *', { name: 'audit-log-purge', timeZone: EVENT_TIMEZONE })
  async handlePurgeCron(): Promise<void> {
    // Exceção que escapa do cron sai por `console.error` da lib, fora do Pino.
    try {
      await this.purgeExpired();
    } catch (err: unknown) {
      this.logger.error({ err }, 'Falha ao purgar registros de auditoria');
    }
  }

  async purgeExpired(now: Date = new Date()): Promise<number> {
    const threshold = subtractCalendarYears(now, AUDIT_RETENTION_YEARS);
    let total = 0;
    let hasMore = true;

    // O número de lotes só se descobre apagando: o último é o que vem incompleto.
    while (hasMore) {
      const { count } = await this.prisma.client.auditLog.deleteMany({
        where: { createdAt: { lt: threshold } },
        limit: PURGE_BATCH_SIZE,
      });

      total += count;
      hasMore = count === PURGE_BATCH_SIZE;
    }

    if (total > 0) {
      this.logger.log(`Registros de auditoria purgados — count=${total}`);
    }

    return total;
  }
}
