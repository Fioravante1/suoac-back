import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import type { Prisma } from '../generated/prisma/client';
import { EventStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { notEndedEventWhere, startOfTodayInEventTimezone } from './event-calendar.util';
import type { EventLifecycleResult } from './interfaces/event-lifecycle-result.interface';

/** Status a partir dos quais o job pode finalizar um evento automaticamente. */
const FINISHABLE_STATUSES: EventStatus[] = [EventStatus.OPEN, EventStatus.CLOSED];

interface EventSnapshot {
  id: string;
  title: string;
  status: EventStatus;
  circuitId: string;
}

/**
 * Transicoes automaticas do ciclo de vida do evento, executadas por cron:
 *
 * 1. `OPEN -> CLOSED` quando o prazo de inscricao (`registrationDeadline`) expira,
 *    gravando o prazo como o momento em que as inscricoes encerraram.
 * 2. `OPEN | CLOSED -> FINISHED` a partir do dia seguinte ao ultimo dia do evento.
 *
 * O passo 2 aceita `OPEN` como origem (diferente das transicoes manuais, que
 * exigem `CLOSED` antes) para que nenhum evento com data ja passada fique preso
 * em aberto caso o prazo de inscricao tenha sido configurado depois do evento.
 *
 * As transicoes usam `updateMany` com o status atual no `where`, o que as torna
 * idempotentes e seguras quando ha mais de uma instancia da aplicacao rodando.
 */
@Injectable()
export class EventLifecycleService {
  private readonly logger = new Logger(EventLifecycleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditRecorder: AuditRecorder,
  ) {}

  @Cron(CronExpression.EVERY_HOUR, { name: 'event-lifecycle' })
  async handleCron(): Promise<void> {
    try {
      const result = await this.runAutoTransitions();
      this.logger.debug(
        `Ciclo de vida de eventos executado — encerrados=${result.closed}, finalizados=${result.finished}`,
      );
    } catch (err: unknown) {
      this.logger.error({ err }, 'Falha ao executar transicoes automaticas de eventos');
    }
  }

  /**
   * Aplica todas as transicoes automaticas pendentes.
   *
   * @param now Momento de referencia (injetavel para testes).
   */
  async runAutoTransitions(now: Date = new Date()): Promise<EventLifecycleResult> {
    const closed = await this.closeExpiredRegistrations(now);
    const finished = await this.finishPastEvents(now);

    return { closed, finished };
  }

  /**
   * `OPEN -> CLOSED` para eventos cujo prazo de inscricao ja expirou. As inscricoes
   * encerraram no prazo, nao na hora em que o job passou: "ate 12/10" acaba no fim
   * do dia 12, e o job so ve o evento depois da meia-noite, ja no dia 13.
   */
  private async closeExpiredRegistrations(now: Date): Promise<number> {
    const events = await this.prisma.client.event.findMany({
      where: { status: EventStatus.OPEN, registrationDeadline: { lt: now } },
      select: { id: true, title: true, status: true, circuitId: true, registrationDeadline: true },
    });

    return this.applyTransition(
      events,
      EventStatus.OPEN,
      EventStatus.CLOSED,
      'REGISTRATION_DEADLINE_EXPIRED',
      (event) => ({ registrationClosedAt: event.registrationDeadline }),
    );
  }

  /**
   * `OPEN | CLOSED -> FINISHED` para eventos cujo ultimo dia programado ja passou:
   * a partir do dia seguinte ao ultimo dia, no fuso do evento.
   */
  private async finishPastEvents(now: Date): Promise<number> {
    const todayStart = startOfTodayInEventTimezone(now);

    const events = await this.prisma.client.event.findMany({
      where: {
        status: { in: FINISHABLE_STATUSES },
        eventDays: { some: {} },
        NOT: notEndedEventWhere(todayStart),
      },
      select: { id: true, title: true, status: true, circuitId: true },
    });

    return this.applyTransition(events, FINISHABLE_STATUSES, EventStatus.FINISHED, 'EVENT_DATE_PASSED');
  }

  /**
   * Atualiza o status dos eventos e grava o audit log correspondente na mesma
   * transacao. O `expectedStatus` no `where` evita sobrescrever um evento que
   * mudou de status entre a leitura e a escrita (ex: cancelado nesse intervalo);
   * esse evento tambem nao entra no audit log.
   *
   * Uma escrita por evento, porque o que acompanha o status pode depender do
   * proprio evento (`extraData`), como o prazo que vira o encerramento.
   */
  private async applyTransition<TEvent extends EventSnapshot>(
    events: TEvent[],
    expectedStatus: EventStatus | EventStatus[],
    nextStatus: EventStatus,
    reason: string,
    extraData: (event: TEvent) => Prisma.EventUpdateManyMutationInput = () => ({}),
  ): Promise<number> {
    if (events.length === 0) {
      return 0;
    }

    const status = Array.isArray(expectedStatus) ? { in: expectedStatus } : expectedStatus;
    const updated = await this.prisma.client.$transaction(async (tx) => {
      const changed: TEvent[] = [];

      for (const event of events) {
        const { count } = await tx.event.updateMany({
          where: { id: event.id, status },
          data: { status: nextStatus, ...extraData(event) },
        });

        if (count === 1) {
          changed.push(event);
        }
      }

      await this.auditRecorder.recordMany(
        tx,
        changed.map((event) => ({
          action: 'UPDATE',
          entity: 'Event',
          entityId: event.id,
          userId: null,
          oldValues: { status: event.status },
          newValues: { status: nextStatus },
          actor: { type: 'SYSTEM', job: 'event-lifecycle', reason },
        })),
      );

      return changed;
    });

    for (const event of updated) {
      this.logger.log(
        `Status do evento alterado automaticamente — id=${event.id}, ${event.status} -> ${nextStatus}, ` +
          `motivo=${reason}, circuitId=${event.circuitId}`,
      );
    }

    return updated.length;
  }
}
