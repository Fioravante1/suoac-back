import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { BusOccupancyService } from '../buses/bus-occupancy.service';
import { checkCircuitOwnership } from '../common/authorization/circuit-ownership.util';
import { addMoney, compareMoney, percentageMoney, subtractMoney } from '../common/money/money.util';
import {
  EVENT_PARTICIPATING_CONGREGATIONS,
  extractParticipatingCongregationIds,
} from '../events/event-participation.util';
import { Prisma } from '../generated/prisma/client';
import { CongregationListStatus, EventStatus, PaymentStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { buildOverviewAlerts } from './event-overview-alerts.util';
import type { EventOverviewResponse, OverviewCongregationRow } from './interfaces/event-overview-response.interface';

const OVERVIEW_EVENT_SELECT = {
  circuitId: true,
  status: true,
  registrationDeadline: true,
  allCongregations: true,
  ...EVENT_PARTICIPATING_CONGREGATIONS,
} satisfies Prisma.EventSelect;

const OVERVIEW_CONGREGATION_SELECT = { id: true, name: true, isActive: true } satisfies Prisma.CongregationSelect;

type OverviewCongregation = Prisma.CongregationGetPayload<{ select: typeof OVERVIEW_CONGREGATION_SELECT }>;

interface PaymentGroup {
  congregationId: string;
  paymentStatus: PaymentStatus;
  _count: number;
  _sum: { totalAmount: Prisma.Decimal | null; paidAmount: Prisma.Decimal | null };
}

interface OverviewSnapshot {
  event: Prisma.EventGetPayload<{ select: typeof OVERVIEW_EVENT_SELECT }>;
  congregations: OverviewCongregation[];
  paymentGroups: PaymentGroup[];
  finalizedIds: ReadonlySet<string>;
  /** Inscrições com valor a receber e nada pago. */
  unpaid: Pick<PaymentGroup, '_count' | '_sum'>;
}

/** Rascunho ainda não recebe inscrições; finalizado e cancelado não têm mais o que resolver. */
const STATUSES_WITH_ALERTS: readonly EventStatus[] = [EventStatus.OPEN, EventStatus.CLOSED];

@Injectable()
export class EventOverviewService {
  private readonly logger = new Logger(EventOverviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly busOccupancyService: BusOccupancyService,
  ) {}

  /** Ranking de pagamento das congregações do evento e pendências que pedem ação do circuito. */
  async getOverview(eventId: string, user: JwtPayload): Promise<EventOverviewResponse> {
    const { event, congregations, paymentGroups, finalizedIds, unpaid } = await this.loadSnapshot(eventId, user);
    const rows = this.buildRanking(congregations, paymentGroups, finalizedIds);

    this.logger.debug(`Visão geral consultada — eventId=${eventId}, congregações=${rows.length}`);

    if (!STATUSES_WITH_ALERTS.includes(event.status)) {
      return { congregations: rows, alerts: [] };
    }

    const { days } = await this.busOccupancyService.getEventOccupancy(eventId, user);
    const alerts = buildOverviewAlerts({
      event,
      days,
      congregations: rows,
      pendingListsCount: congregations.filter(({ id, isActive }) => isActive && !finalizedIds.has(id)).length,
      pendingPayments: {
        count: unpaid._count,
        amount: subtractMoney(unpaid._sum.totalAmount, unpaid._sum.paidAmount),
      },
      now: new Date(),
    });

    return { congregations: rows, alerts };
  }

  /**
   * Tudo do mesmo retrato do banco (`RepeatableRead`): uma inscrição feita no meio da leitura entraria
   * nos pagamentos pendentes e não no ranking, e os números da tela não fechariam.
   */
  private async loadSnapshot(eventId: string, user: JwtPayload): Promise<OverviewSnapshot> {
    return this.prisma.client.$transaction(
      async (tx) => {
        const event = await tx.event.findUnique({ where: { id: eventId }, select: OVERVIEW_EVENT_SELECT });

        if (!event) {
          this.logger.warn(`Evento não encontrado ao consultar a visão geral — eventId=${eventId}`);
          throw new NotFoundException('Evento não encontrado');
        }

        checkCircuitOwnership(user, event.circuitId);

        const paymentGroups = await tx.eventPassenger.groupBy({
          by: ['congregationId', 'paymentStatus'],
          where: { eventId },
          _count: true,
          _sum: { totalAmount: true, paidAmount: true },
        });
        const enrolledIds = [...new Set(paymentGroups.map(({ congregationId }) => congregationId))];

        // A desativada com inscritos continua no ranking, para os totais baterem com o Financeiro.
        const congregations = await tx.congregation.findMany({
          where: {
            circuitId: event.circuitId,
            OR: [
              {
                isActive: true,
                ...(event.allCongregations === false && { id: { in: extractParticipatingCongregationIds(event) } }),
              },
              { id: { in: enrolledIds } },
            ],
          },
          select: OVERVIEW_CONGREGATION_SELECT,
        });
        const finalizedLists = await tx.congregationEventStatus.findMany({
          where: { eventId, status: CongregationListStatus.FINALIZED },
          select: { congregationId: true },
        });

        // Inscrição de valor zero também fica PENDING, mas não há o que receber dela.
        const unpaid = await tx.eventPassenger.aggregate({
          where: { eventId, paymentStatus: PaymentStatus.PENDING, totalAmount: { gt: 0 } },
          _count: true,
          _sum: { totalAmount: true, paidAmount: true },
        });

        return {
          event,
          congregations,
          paymentGroups,
          finalizedIds: new Set(finalizedLists.map(({ congregationId }) => congregationId)),
          unpaid,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  /** Maior percentual primeiro; sem percentual no fim; empate por nome. */
  private buildRanking(
    congregations: OverviewCongregation[],
    paymentGroups: PaymentGroup[],
    finalizedIds: ReadonlySet<string>,
  ): OverviewCongregationRow[] {
    return congregations
      .map((congregation) =>
        this.toRow(
          congregation,
          paymentGroups.filter(({ congregationId }) => congregationId === congregation.id),
          finalizedIds.has(congregation.id),
        ),
      )
      .sort((a, b) => (b.paidPercentage ?? -1) - (a.paidPercentage ?? -1) || a.name.localeCompare(b.name, 'pt-BR'));
  }

  private toRow(
    congregation: OverviewCongregation,
    groups: PaymentGroup[],
    isFinalized: boolean,
  ): OverviewCongregationRow {
    const billable = groups.filter(({ paymentStatus }) => paymentStatus !== PaymentStatus.EXEMPT);
    const totalExpected = addMoney(...billable.map(({ _sum }) => _sum.totalAmount));
    const totalReceived = addMoney(...billable.map(({ _sum }) => _sum.paidAmount));

    return {
      congregationId: congregation.id,
      name: congregation.name,
      passengers: groups.reduce((total, { _count }) => total + _count, 0),
      totalExpected,
      totalReceived,
      paidPercentage: compareMoney(totalExpected, 0) > 0 ? percentageMoney(totalReceived, totalExpected) : null,
      listStatus: isFinalized ? CongregationListStatus.FINALIZED : CongregationListStatus.PENDING,
    };
  }
}
