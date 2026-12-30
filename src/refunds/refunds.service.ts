import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { checkCircuitOwnership, checkCongregationPermission } from '../common/authorization/circuit-ownership.util';
import { resolveCongregationScope } from '../common/authorization/congregation-scope.util';
import { checkCircuitRole } from '../common/authorization/role-policy.util';
import { PDF_CONTENT_TYPE, XLSX_CONTENT_TYPE } from '../common/export/export.constants';
import type { ExportFileResult } from '../common/export/financial-export.interface';
import {
  addMoney,
  compareMoney,
  formatMoney,
  formatMoneyPtBR,
  percentageMoney,
  subtractMoney,
} from '../common/money/money.util';
import { PdfService } from '../common/pdf/pdf.service';
import { XlsxService } from '../common/xlsx/xlsx.service';
import type { Prisma } from '../generated/prisma/client';
import { EventStatus } from '../generated/prisma/enums';
import { EVENT_ERROR_CODES, fieldErrorBody } from '../common/exceptions/field-error.util';
import { EVENT_PARTICIPATING_CONGREGATIONS, userParticipatesInEvent } from '../events/event-participation.util';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateRefundDto } from './dto/create-refund.dto';
import type { ExportRefundsQueryDto } from './dto/export-refunds-query.dto';
import type { ListRefundsQueryDto } from './dto/list-refunds-query.dto';
import type {
  CongregationRefundStatus,
  CongregationRefundSummary,
  EventRefundsSummaryResponse,
  RefundResponse,
} from './interfaces/refund-response.interface';

const REFUND_STATUS_LABELS: Record<CongregationRefundStatus, string> = {
  PENDING: 'Pendente',
  IN_PROGRESS: 'Em andamento',
  REFUNDED: 'Devolvido',
};

interface LoadedCancelledEvent {
  id: string;
  title: string;
  circuitId: string;
  status: EventStatus;
}

interface CongregationAccumulator {
  congregationId: string;
  congregationName: string;
  totalPassengers: number;
  paidPassengers: number;
  totalReceived: string;
}

function computeRefundStatus(totalReceived: string, totalRefunded: string): CongregationRefundStatus {
  if (compareMoney(totalRefunded, totalReceived) >= 0) {
    return 'REFUNDED';
  }
  if (compareMoney(totalRefunded, 0) > 0) {
    return 'IN_PROGRESS';
  }
  return 'PENDING';
}

@Injectable()
export class RefundsService {
  private readonly logger = new Logger(RefundsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
    private readonly pdfService: PdfService,
    private readonly xlsxService: XlsxService,
  ) {}

  async getSummary(eventId: string, user: JwtPayload): Promise<EventRefundsSummaryResponse> {
    const event = await this.loadCancelledEvent(eventId, user);
    return this.buildSummary(event, user);
  }

  async findByEvent(eventId: string, user: JwtPayload, query: ListRefundsQueryDto): Promise<RefundResponse[]> {
    const event = await this.loadCancelledEvent(eventId, user);
    const scopedCongregationId = await resolveCongregationScope(
      this.prisma,
      user,
      event.circuitId,
      query.congregationId,
    );

    const refunds = await this.prisma.client.refund.findMany({
      where: scopedCongregationId ? { eventId, congregationId: scopedCongregationId } : { eventId },
      include: { congregation: { select: { name: true } } },
      orderBy: [{ refundedAt: 'desc' }, { createdAt: 'desc' }],
    });

    return refunds.map((refund) => this.toResponse(refund));
  }

  async create(eventId: string, user: JwtPayload, dto: CreateRefundDto): Promise<RefundResponse> {
    const event = await this.loadCancelledEvent(eventId, user);
    checkCongregationPermission(user, dto.congregationId, 'devoluções');

    const congregation = await this.prisma.client.congregation.findUnique({
      where: { id: dto.congregationId },
      select: { id: true, name: true, circuitId: true },
    });

    if (!congregation || congregation.circuitId !== event.circuitId) {
      throw new NotFoundException('Congregação não encontrada neste circuito');
    }

    const refundedAtDate = new Date(dto.refundedAt);
    if (Number.isNaN(refundedAtDate.getTime())) {
      throw new BadRequestException('Data da devolução inválida');
    }
    if (refundedAtDate > new Date()) {
      throw new UnprocessableEntityException('A data da devolução não pode ser futura');
    }

    const normalizedObservations = dto.observations?.trim() || null;

    const created = await this.prisma.client.$transaction(async (tx: Prisma.TransactionClient) => {
      // Serializa devoluções concorrentes para o mesmo par (evento, congregação),
      // evitando estouro de saldo sob READ COMMITTED mesmo antes da primeira linha existir.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${eventId}), hashtext(${dto.congregationId}))`;

      const [receivedAgg, refundedAgg] = await Promise.all([
        tx.eventPassenger.aggregate({
          where: { eventId, congregationId: dto.congregationId },
          _sum: { paidAmount: true },
        }),
        tx.refund.aggregate({
          where: { eventId, congregationId: dto.congregationId },
          _sum: { amount: true },
        }),
      ]);

      const totalReceived = formatMoney(receivedAgg._sum.paidAmount);
      if (compareMoney(totalReceived, 0) <= 0) {
        throw new UnprocessableEntityException('Esta congregação não possui pagamentos recebidos para devolução');
      }

      const totalRefunded = formatMoney(refundedAgg._sum.amount);
      const pendingAmount = subtractMoney(totalReceived, totalRefunded);

      if (compareMoney(pendingAmount, 0) <= 0) {
        throw new UnprocessableEntityException('A devolução desta congregação já foi quitada');
      }

      if (compareMoney(dto.amount, pendingAmount) > 0) {
        throw new UnprocessableEntityException(
          `Valor excede o saldo pendente de devolução de R$ ${formatMoneyPtBR(pendingAmount)}`,
        );
      }

      const refund = await tx.refund.create({
        data: {
          amount: dto.amount,
          refundedAt: refundedAtDate,
          observations: normalizedObservations,
          eventId,
          congregationId: dto.congregationId,
          registeredById: user.sub,
        },
        include: { congregation: { select: { name: true } } },
      });

      await tx.auditLog.create({
        data: this.auditLogService.buildCreateData('CREATE', 'Refund', refund.id, user.sub, {
          oldValues: null,
          newValues: {
            id: refund.id,
            eventId: refund.eventId,
            congregationId: refund.congregationId,
            amount: formatMoney(refund.amount),
            refundedAt: refund.refundedAt.toISOString(),
            observations: refund.observations,
          },
        }),
      });

      return refund;
    });

    this.logger.log(
      `Devolução registrada — id=${created.id} eventId=${eventId} congregationId=${dto.congregationId} amount=${formatMoney(created.amount)}`,
    );

    return this.toResponse(created);
  }

  /** Só o circuito estorna: a congregação recebe o dinheiro e não apaga o próprio lançamento. */
  async remove(id: string, user: JwtPayload): Promise<void> {
    checkCircuitRole(user, 'estornar devoluções');

    const refund = await this.prisma.client.refund.findUnique({
      where: { id },
      include: { event: { select: { circuitId: true, status: true } } },
    });

    if (!refund) {
      throw new NotFoundException('Devolução não encontrada');
    }

    checkCircuitOwnership(user, refund.event.circuitId);
    this.ensureEventCancelled(refund.event.status);

    await this.prisma.client.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.refund.delete({ where: { id } });

      await tx.auditLog.create({
        data: this.auditLogService.buildCreateData('DELETE', 'Refund', id, user.sub, {
          oldValues: {
            id: refund.id,
            eventId: refund.eventId,
            congregationId: refund.congregationId,
            amount: formatMoney(refund.amount),
            refundedAt: refund.refundedAt.toISOString(),
            observations: refund.observations,
          },
          newValues: null,
        }),
      });
    });

    this.logger.log(`Devolução removida — id=${id} eventId=${refund.eventId}`);
  }

  async exportSummary(eventId: string, user: JwtPayload, query: ExportRefundsQueryDto): Promise<ExportFileResult> {
    const event = await this.loadCancelledEvent(eventId, user);
    const [summary, currentUser] = await Promise.all([
      this.buildSummary(event, user),
      this.prisma.client.user.findUnique({ where: { id: user.sub }, select: { name: true } }),
    ]);

    const exportData = {
      eventTitle: event.title,
      generatedAt: new Date(),
      generatedByName: currentUser?.name ?? 'Usuário',
      totals: summary.totals,
      congregations: summary.congregations.map((c) => ({
        congregationName: c.congregationName,
        totalPassengers: c.totalPassengers,
        totalReceived: c.totalReceived,
        totalRefunded: c.totalRefunded,
        pendingAmount: c.pendingAmount,
        refundedPercentage: c.refundedPercentage,
        statusLabel: REFUND_STATUS_LABELS[c.status],
      })),
    };

    const format = query.format ?? 'xlsx';
    if (format === 'pdf') {
      const buffer = await this.pdfService.generateRefundsSummaryPdf(exportData);
      return {
        buffer,
        filename: `devolucoes-${eventId}.pdf`,
        contentType: PDF_CONTENT_TYPE,
      };
    }

    const buffer = await this.xlsxService.generateRefundsSummary(exportData);
    return {
      buffer,
      filename: `devolucoes-${eventId}.xlsx`,
      contentType: XLSX_CONTENT_TYPE,
    };
  }

  private async buildSummary(event: LoadedCancelledEvent, user: JwtPayload): Promise<EventRefundsSummaryResponse> {
    const scopedCongregationId = await resolveCongregationScope(this.prisma, user, event.circuitId);

    const passengerWhere: Prisma.EventPassengerWhereInput = scopedCongregationId
      ? { eventId: event.id, congregationId: scopedCongregationId }
      : { eventId: event.id };

    const refundWhere: Prisma.RefundWhereInput = scopedCongregationId
      ? { eventId: event.id, congregationId: scopedCongregationId }
      : { eventId: event.id };

    const [eventPassengers, refundedByCongregation] = await Promise.all([
      this.prisma.client.eventPassenger.findMany({
        where: passengerWhere,
        select: {
          congregationId: true,
          paidAmount: true,
          congregation: { select: { name: true } },
        },
      }),
      this.prisma.client.refund.groupBy({
        by: ['congregationId'],
        where: refundWhere,
        _sum: { amount: true },
      }),
    ]);

    const refundedMap = new Map<string, string>(
      refundedByCongregation.map((row) => [row.congregationId, formatMoney(row._sum.amount)]),
    );

    const byCongregation = new Map<string, CongregationAccumulator>();
    for (const ep of eventPassengers) {
      const existing = byCongregation.get(ep.congregationId) ?? {
        congregationId: ep.congregationId,
        congregationName: ep.congregation.name,
        totalPassengers: 0,
        paidPassengers: 0,
        totalReceived: '0.00',
      };
      const hasPayment = compareMoney(ep.paidAmount, 0) > 0;
      byCongregation.set(ep.congregationId, {
        congregationId: existing.congregationId,
        congregationName: existing.congregationName,
        totalPassengers: existing.totalPassengers + 1,
        paidPassengers: existing.paidPassengers + (hasPayment ? 1 : 0),
        totalReceived: addMoney(existing.totalReceived, ep.paidAmount),
      });
    }

    const congregations: CongregationRefundSummary[] = Array.from(byCongregation.values())
      .filter((item) => compareMoney(item.totalReceived, 0) > 0)
      .map((item) => {
        const totalRefunded = refundedMap.get(item.congregationId) ?? '0.00';
        const rawPending = subtractMoney(item.totalReceived, totalRefunded);
        const pendingAmount = compareMoney(rawPending, 0) > 0 ? rawPending : '0.00';
        return {
          congregationId: item.congregationId,
          congregationName: item.congregationName,
          totalPassengers: item.totalPassengers,
          paidPassengers: item.paidPassengers,
          totalReceived: item.totalReceived,
          totalRefunded,
          pendingAmount,
          refundedPercentage: percentageMoney(totalRefunded, item.totalReceived),
          status: computeRefundStatus(item.totalReceived, totalRefunded),
        };
      })
      .sort((a, b) => a.congregationName.localeCompare(b.congregationName, 'pt-BR'));

    const totalReceived = addMoney(...congregations.map((c) => c.totalReceived));
    const totalRefunded = addMoney(...congregations.map((c) => c.totalRefunded));
    const totalPending = addMoney(...congregations.map((c) => c.pendingAmount));
    const paidPassengers = Array.from(byCongregation.values()).reduce((sum, item) => sum + item.paidPassengers, 0);
    const settledCongregations = congregations.filter((c) => c.status === 'REFUNDED').length;

    return {
      totals: {
        affectedPassengers: eventPassengers.length,
        affectedCongregations: byCongregation.size,
        paidPassengers,
        totalReceived,
        totalRefunded,
        totalPending,
        refundedPercentage: percentageMoney(totalRefunded, totalReceived),
        totalCongregations: congregations.length,
        settledCongregations,
      },
      congregations,
    };
  }

  private async loadCancelledEvent(eventId: string, user: JwtPayload): Promise<LoadedCancelledEvent> {
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      select: {
        id: true,
        title: true,
        circuitId: true,
        status: true,
        allCongregations: true,
        ...EVENT_PARTICIPATING_CONGREGATIONS,
      },
    });

    if (!event) {
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    if (!userParticipatesInEvent(event, user)) {
      throw new ForbiddenException(
        fieldErrorBody(403, 'Esta congregação não participa deste evento', {
          code: EVENT_ERROR_CODES.CONGREGATION_NOT_PARTICIPATING,
        }),
      );
    }

    this.ensureEventCancelled(event.status);

    return event;
  }

  private ensureEventCancelled(status: EventStatus): void {
    if (status !== EventStatus.CANCELLED) {
      throw new UnprocessableEntityException('Devoluções só são permitidas para eventos cancelados');
    }
  }

  private toResponse(refund: {
    id: string;
    eventId: string;
    congregationId: string;
    congregation: { name: string };
    amount: Prisma.Decimal;
    refundedAt: Date;
    observations: string | null;
    registeredById: string;
    createdAt: Date;
  }): RefundResponse {
    return {
      id: refund.id,
      eventId: refund.eventId,
      congregationId: refund.congregationId,
      congregationName: refund.congregation.name,
      amount: formatMoney(refund.amount),
      refundedAt: refund.refundedAt,
      observations: refund.observations,
      registeredById: refund.registeredById,
      createdAt: refund.createdAt,
    };
  }
}
