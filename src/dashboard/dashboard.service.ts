import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { AuditLogService } from '../audit-log/audit-log.service';
import {
  checkCircuitOwnership,
  getUserCongregationIds,
  isCircuitRole,
} from '../common/authorization/circuit-ownership.util';
import { PDF_CONTENT_TYPE, XLSX_CONTENT_TYPE, type ExportFormat } from '../common/export/export.constants';
import type { ExportFileResult, FinancialSummaryExportData } from '../common/export/financial-export.interface';
import { addMoney, formatMoney, subtractMoney } from '../common/money/money.util';
import { PdfService } from '../common/pdf/pdf.service';
import { XlsxService } from '../common/xlsx/xlsx.service';
import {
  assertCongregationParticipates,
  EVENT_PARTICIPATING_CONGREGATIONS,
  type EventParticipationShape,
  pickParticipatingCongregationId,
} from '../events/event-participation.util';
import type { Prisma } from '../generated/prisma/client';
import { CongregationListStatus, EventDayStatus, EventStatus, PaymentStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import type {
  DashboardDayCount,
  DashboardPaymentBreakdown,
  DashboardPendingPassenger,
  DashboardResponse,
  DashboardStats,
} from './interfaces/congregation-dashboard-response.interface';
import type {
  CongregationFinancialRow,
  FinancialSummaryResponse,
} from './interfaces/financial-summary-response.interface';

/** Poltronas livres por dia. O dia sem ônibus ou cancelado não entra. */
type FreeSeatsByDay = ReadonlyMap<string, number>;

interface BreakdownEntry {
  paymentStatus: string;
  _count: number;
  _sum: { totalAmount: Prisma.Decimal | null; paidAmount: Prisma.Decimal | null };
}

@Injectable()
export class DashboardService {
  private readonly logger = new Logger(DashboardService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pdfService: PdfService,
    private readonly xlsxService: XlsxService,
    private readonly auditLogService: AuditLogService,
  ) {}

  async getDashboard(eventId: string, user: JwtPayload, congregationId?: string): Promise<DashboardResponse> {
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      include: { eventDays: { orderBy: { dayNumber: 'asc' } }, ...EVENT_PARTICIPATING_CONGREGATIONS },
    });

    if (!event) {
      this.logger.warn(`Evento não encontrado — id=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    if (!isCircuitRole(user.role) && event.status === EventStatus.DRAFT) {
      this.logger.warn(`Acesso negado: Evento em DRAFT — id=${eventId}, role=${user.role}`);
      throw new NotFoundException('Evento não encontrado');
    }

    const resolvedCongregationId = this.resolveCongregationId(user, event, congregationId);

    if (resolvedCongregationId) {
      return this.buildCongregationDashboard(event, resolvedCongregationId, eventId);
    }

    return this.buildCircuitDashboard(event, eventId);
  }

  async getFinancialSummary(eventId: string, user: JwtPayload): Promise<FinancialSummaryResponse> {
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      include: EVENT_PARTICIPATING_CONGREGATIONS,
    });

    if (!event) {
      this.logger.warn(`Evento não encontrado — id=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    if (!isCircuitRole(user.role) && event.status === EventStatus.DRAFT) {
      this.logger.warn(`Acesso negado: Evento em DRAFT — id=${eventId}, role=${user.role}`);
      throw new NotFoundException('Evento não encontrado');
    }

    const congregationFilter = this.resolveCongregationFilter(user, event);

    if (congregationFilter.congregationId) {
      assertCongregationParticipates(event, congregationFilter.congregationId);
    }
    const baseWhere = { eventId, ...congregationFilter };

    const [breakdown, congregationRows] = await Promise.all([
      this.prisma.client.eventPassenger.groupBy({
        by: ['paymentStatus'],
        where: baseWhere,
        _count: true,
        _sum: { totalAmount: true, paidAmount: true },
      }),
      this.buildCongregationRows(eventId, congregationFilter),
    ]);

    const totals = this.computeFinancialTotals(breakdown);

    this.logger.debug(`Financial summary carregado — eventId=${eventId}, passengers=${totals.totalPassengers}`);

    return {
      eventId: event.id,
      eventTitle: event.title,
      ticketPrice: String(event.ticketPrice),
      totals: {
        totalPassengers: totals.totalPassengers,
        totalExpected: totals.totalExpected,
        totalReceived: totals.totalReceived,
        totalPending: totals.totalPending,
        byStatus: this.buildPaymentBreakdown(breakdown),
      },
      congregations: congregationRows,
    };
  }

  /**
   * Exporta o resumo financeiro (PDF ou XLSX). Rota sob `:circuitId` — valida que o
   * evento pertence ao circuito do path (404 cross-circuit). Reusa `getFinancialSummary`
   * (autorização + agregação), sem duplicar query.
   */
  async exportFinancialSummary(
    circuitId: string,
    eventId: string,
    user: JwtPayload,
    format: ExportFormat,
  ): Promise<ExportFileResult> {
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      select: { circuitId: true },
    });

    if (!event || event.circuitId !== circuitId) {
      this.logger.warn(`Evento não encontrado ou fora do circuito — eventId=${eventId}, circuitId=${circuitId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    const summary = await this.getFinancialSummary(eventId, user);
    const requester = await this.prisma.client.user.findUnique({ where: { id: user.sub }, select: { name: true } });

    const data: FinancialSummaryExportData = {
      eventTitle: summary.eventTitle,
      generatedAt: new Date(),
      generatedByName: requester?.name ?? 'Usuário desconhecido',
      totals: summary.totals,
      congregations: summary.congregations,
    };

    const buffer =
      format === 'xlsx'
        ? await this.xlsxService.generateFinancialSummary(data)
        : await this.pdfService.generateFinancialSummaryPdf(data);

    this.logger.log(`Resumo financeiro exportado — eventId=${eventId}, format=${format}`);

    void this.auditLogService
      .log('EXPORT', 'FinancialSummary', eventId, user.sub, {
        oldValues: null,
        newValues: { eventId, circuitId, format, totalCongregations: summary.congregations.length },
      })
      .catch((err: unknown) => this.logger.error({ err }, 'Falha ao gravar audit log de export'));

    return {
      buffer,
      filename: `resumo-financeiro-${eventId}.${format}`,
      contentType: format === 'xlsx' ? XLSX_CONTENT_TYPE : PDF_CONTENT_TYPE,
    };
  }

  private async buildCongregationRows(
    eventId: string,
    congregationFilter: { congregationId?: string },
  ): Promise<CongregationFinancialRow[]> {
    const passengersByCongreation = await this.prisma.client.eventPassenger.groupBy({
      by: ['congregationId', 'paymentStatus'],
      where: { eventId, ...congregationFilter },
      _count: true,
      _sum: { totalAmount: true, paidAmount: true },
    });

    if (passengersByCongreation.length === 0) {
      return [];
    }

    const congregationIds = [...new Set(passengersByCongreation.map((r) => r.congregationId))];

    const congregations = await this.prisma.client.congregation.findMany({
      where: { id: { in: congregationIds } },
      select: { id: true, name: true },
    });

    const nameMap = new Map(congregations.map((c) => [c.id, c.name]));

    const rowMap = new Map<string, CongregationFinancialRow>();

    for (const entry of passengersByCongreation) {
      let row = rowMap.get(entry.congregationId);

      if (!row) {
        row = {
          congregationId: entry.congregationId,
          congregationName: nameMap.get(entry.congregationId) ?? '',
          totalPassengers: 0,
          totalExpected: '0.00',
          totalReceived: '0.00',
          totalPending: '0.00',
          byStatus: { paid: 0, partial: 0, pending: 0, exempt: 0 },
        };
        rowMap.set(entry.congregationId, row);
      }

      row.totalPassengers += entry._count;

      if (entry.paymentStatus !== PaymentStatus.EXEMPT) {
        row.totalExpected = addMoney(row.totalExpected, entry._sum.totalAmount);
        row.totalReceived = addMoney(row.totalReceived, entry._sum.paidAmount);
        row.totalPending = subtractMoney(row.totalExpected, row.totalReceived);
      }

      const statusToKey: Record<string, keyof CongregationFinancialRow['byStatus']> = {
        [PaymentStatus.PAID]: 'paid',
        [PaymentStatus.PARTIAL]: 'partial',
        [PaymentStatus.PENDING]: 'pending',
        [PaymentStatus.EXEMPT]: 'exempt',
      };

      const key = statusToKey[entry.paymentStatus];
      if (key) {
        row.byStatus[key] = entry._count;
      }
    }

    return [...rowMap.values()].sort((a, b) => a.congregationName.localeCompare(b.congregationName));
  }

  private async buildCongregationDashboard(
    event: {
      id: string;
      title: string;
      type: string;
      status: string;
      ticketPrice: unknown;
      registrationDeadline: Date;
      paymentDeadline: Date;
      venue: string;
      address: string | null;
      city: string | null;
      state: string | null;
      circuitId: string;
      allCongregations?: boolean;
      participatingCongregations?: ReadonlyArray<{ congregationId: string }>;
      eventDays: Array<{ id: string; date: Date; label: string; dayNumber: number; status: string }>;
    },
    congregationId: string,
    eventId: string,
  ): Promise<DashboardResponse> {
    const congregation = await this.prisma.client.congregation.findFirst({
      where: { id: congregationId, circuitId: event.circuitId, isActive: true },
    });

    if (!congregation) {
      this.logger.warn(`Congregação não encontrada — id=${congregationId}`);
      throw new NotFoundException('Congregação não encontrada');
    }

    assertCongregationParticipates(event, congregationId);

    const where = { eventId, congregationId };

    const [breakdown, status, pendingPassengers, totalPendingPassengers, countByDay, freeSeatsByDay] =
      await Promise.all([
        this.prisma.client.eventPassenger.groupBy({
          by: ['paymentStatus'],
          where,
          _count: true,
          _sum: { totalAmount: true, paidAmount: true },
        }),
        this.prisma.client.congregationEventStatus.findUnique({
          where: { congregationId_eventId: { congregationId, eventId } },
        }),
        this.prisma.client.eventPassenger.findMany({
          where: {
            ...where,
            paymentStatus: { in: [PaymentStatus.PENDING, PaymentStatus.PARTIAL] },
          },
          include: { passenger: { select: { name: true } } },
          orderBy: { passenger: { name: 'asc' } },
          take: 5,
        }),
        this.prisma.client.eventPassenger.count({
          where: {
            ...where,
            paymentStatus: { in: [PaymentStatus.PENDING, PaymentStatus.PARTIAL] },
          },
        }),
        this.countPassengersByDay(eventId, event.eventDays, congregationId),
        this.loadFreeSeatsByDay(eventId),
      ]);

    const totals = this.computeFinancialTotals(breakdown);

    this.logger.debug(
      `Dashboard (congregação) carregado — eventId=${eventId}, congregationId=${congregationId}, passengers=${totals.totalPassengers}`,
    );

    return {
      event: this.buildEventInfo(event, freeSeatsByDay),
      congregation: {
        id: congregation.id,
        name: congregation.name,
        listStatus: status?.status ?? CongregationListStatus.PENDING,
      },
      stats: this.toStatsResponse(totals),
      paymentBreakdown: this.buildPaymentBreakdown(breakdown),
      pendingPassengers: pendingPassengers.map((ep) => this.toPendingPassengerResponse(ep)),
      totalPendingPassengers,
      totalOutstanding: this.sumOutstanding(breakdown),
      passengersByDay: this.buildPassengersByDay(event.eventDays, countByDay, freeSeatsByDay),
    };
  }

  private async buildCircuitDashboard(
    event: {
      id: string;
      title: string;
      type: string;
      status: string;
      ticketPrice: unknown;
      registrationDeadline: Date;
      paymentDeadline: Date;
      venue: string;
      address: string | null;
      city: string | null;
      state: string | null;
      circuitId: string;
      eventDays: Array<{ id: string; date: Date; label: string; dayNumber: number; status: string }>;
    },
    eventId: string,
  ): Promise<DashboardResponse> {
    const where = { eventId };

    const [breakdown, pendingPassengers, totalPendingPassengers, countByDay, freeSeatsByDay] = await Promise.all([
      this.prisma.client.eventPassenger.groupBy({
        by: ['paymentStatus'],
        where,
        _count: true,
        _sum: { totalAmount: true, paidAmount: true },
      }),
      this.prisma.client.eventPassenger.findMany({
        where: {
          ...where,
          paymentStatus: { in: [PaymentStatus.PENDING, PaymentStatus.PARTIAL] },
        },
        include: { passenger: { select: { name: true } } },
        orderBy: { passenger: { name: 'asc' } },
        take: 5,
      }),
      this.prisma.client.eventPassenger.count({
        where: {
          ...where,
          paymentStatus: { in: [PaymentStatus.PENDING, PaymentStatus.PARTIAL] },
        },
      }),
      this.countPassengersByDay(eventId, event.eventDays),
      this.loadFreeSeatsByDay(eventId),
    ]);

    const totals = this.computeFinancialTotals(breakdown);

    this.logger.debug(`Dashboard (circuito) carregado — eventId=${eventId}, passengers=${totals.totalPassengers}`);

    return {
      event: this.buildEventInfo(event, freeSeatsByDay),
      congregation: null,
      stats: this.toStatsResponse(totals),
      paymentBreakdown: this.buildPaymentBreakdown(breakdown),
      pendingPassengers: pendingPassengers.map((ep) => this.toPendingPassengerResponse(ep)),
      totalPendingPassengers,
      totalOutstanding: this.sumOutstanding(breakdown),
      passengersByDay: this.buildPassengersByDay(event.eventDays, countByDay, freeSeatsByDay),
    };
  }

  private resolveCongregationId(
    user: JwtPayload,
    event: EventParticipationShape,
    congregationId?: string,
  ): string | null {
    if (isCircuitRole(user.role)) {
      return congregationId ?? null;
    }

    const allowedIds = getUserCongregationIds(user);
    const defaultId = user.congregationId ?? allowedIds[0];
    if (!defaultId) {
      throw new ForbiddenException('Usuário de congregação sem congregação vinculada');
    }

    if (congregationId && allowedIds.includes(congregationId)) {
      return congregationId;
    }

    return pickParticipatingCongregationId(event, allowedIds, user.congregationId) ?? defaultId;
  }

  private resolveCongregationFilter(user: JwtPayload, event: EventParticipationShape): { congregationId?: string } {
    if (isCircuitRole(user.role)) {
      return {};
    }

    const allowedIds = getUserCongregationIds(user);
    if (allowedIds.length === 0) {
      throw new ForbiddenException('Usuário de congregação sem congregação vinculada');
    }

    const participatingId = pickParticipatingCongregationId(event, allowedIds, user.congregationId);
    return { congregationId: participatingId ?? user.congregationId ?? allowedIds[0] };
  }

  private computeFinancialTotals(breakdown: BreakdownEntry[]): {
    totalPassengers: number;
    totalExpected: string;
    totalReceived: string;
    totalPending: string;
  } {
    const billable = breakdown.filter((e) => e.paymentStatus !== PaymentStatus.EXEMPT);
    const totalPassengers = breakdown.reduce((sum, e) => sum + e._count, 0);
    const totalExpected = addMoney(...billable.map((e) => e._sum.totalAmount));
    const totalReceived = addMoney(...billable.map((e) => e._sum.paidAmount));

    return { totalPassengers, totalExpected, totalReceived, totalPending: subtractMoney(totalExpected, totalReceived) };
  }

  /** Só quem deve: o crédito de uma inscrição não paga a dívida de outra. */
  private sumOutstanding(breakdown: BreakdownEntry[]): string {
    const owing = breakdown.filter(
      ({ paymentStatus }) => paymentStatus === PaymentStatus.PENDING || paymentStatus === PaymentStatus.PARTIAL,
    );

    return subtractMoney(
      addMoney(...owing.map((e) => e._sum.totalAmount)),
      addMoney(...owing.map((e) => e._sum.paidAmount)),
    );
  }

  private toStatsResponse(totals: {
    totalPassengers: number;
    totalExpected: string;
    totalReceived: string;
    totalPending: string;
  }): DashboardStats {
    return {
      totalPassengers: totals.totalPassengers,
      totalExpected: totals.totalExpected,
      totalReceived: totals.totalReceived,
      totalPending: totals.totalPending,
    };
  }

  private buildEventInfo(
    event: {
      id: string;
      title: string;
      type: string;
      status: string;
      ticketPrice: unknown;
      registrationDeadline: Date;
      paymentDeadline: Date;
      venue: string;
      address: string | null;
      city: string | null;
      state: string | null;
      eventDays: Array<{ id: string; date: Date; label: string; dayNumber: number; status: string }>;
    },
    freeSeatsByDay: FreeSeatsByDay,
  ): DashboardResponse['event'] {
    return {
      id: event.id,
      title: event.title,
      type: event.type,
      status: event.status,
      ticketPrice: String(event.ticketPrice),
      registrationDeadline: event.registrationDeadline,
      paymentDeadline: event.paymentDeadline,
      venue: event.venue,
      address: event.address,
      city: event.city,
      state: event.state,
      days: event.eventDays.map((d) => ({
        id: d.id,
        date: d.date,
        label: d.label,
        dayNumber: d.dayNumber,
        status: d.status,
        freeSeats: freeSeatsByDay.get(d.id) ?? null,
      })),
    };
  }

  buildPaymentBreakdown(breakdown: Array<{ paymentStatus: string; _count: number }>): DashboardPaymentBreakdown {
    const statusToKey: Record<string, keyof DashboardPaymentBreakdown> = {
      [PaymentStatus.PAID]: 'paid',
      [PaymentStatus.PARTIAL]: 'partial',
      [PaymentStatus.PENDING]: 'pending',
      [PaymentStatus.EXEMPT]: 'exempt',
    };

    return breakdown.reduce<DashboardPaymentBreakdown>(
      (acc, entry) => {
        const key = statusToKey[entry.paymentStatus];
        if (key) {
          acc[key] = entry._count;
        }
        return acc;
      },
      { paid: 0, partial: 0, pending: 0, exempt: 0 },
    );
  }

  /** Eventos de um único dia (assembleia) não precisam de quebra por dia: o total já atende. */
  private async countPassengersByDay(
    eventId: string,
    eventDays: ReadonlyArray<{ id: string }>,
    congregationId?: string,
  ): Promise<ReadonlyMap<string, number>> {
    if (eventDays.length <= 1) {
      return new Map();
    }

    const grouped = await this.prisma.client.eventPassengerDay.groupBy({
      by: ['eventDayId'],
      where: { eventPassenger: { eventId, ...(congregationId ? { congregationId } : {}) } },
      _count: true,
    });

    return new Map(grouped.map((g) => [g.eventDayId, g._count]));
  }

  private buildPassengersByDay(
    eventDays: ReadonlyArray<{ id: string; date: Date; label: string; dayNumber: number }>,
    countByDay: ReadonlyMap<string, number>,
    freeSeatsByDay: FreeSeatsByDay,
  ): DashboardDayCount[] {
    if (eventDays.length <= 1) {
      return [];
    }

    return eventDays.map((day) => ({
      eventDayId: day.id,
      dayNumber: day.dayNumber,
      label: day.label,
      date: day.date,
      totalPassengers: countByDay.get(day.id) ?? 0,
      freeSeats: freeSeatsByDay.get(day.id) ?? null,
    }));
  }

  /**
   * Poltronas livres do circuito inteiro em cada dia. Os papéis da congregação também recebem este
   * número, por isso a consulta só conta: nenhum dado de passageiro sai do banco.
   */
  private async loadFreeSeatsByDay(eventId: string): Promise<FreeSeatsByDay> {
    const days = await this.prisma.client.eventDay.findMany({
      where: { eventId, status: EventDayStatus.ACTIVE, buses: { some: {} } },
      select: {
        id: true,
        buses: { select: { capacity: true } },
        _count: { select: { eventPassengerDays: { where: { busId: { not: null } } } } },
      },
    });

    // Capacidade e ocupação vêm de SQLs separados: uma mudança entre eles não pode dar negativo.
    return new Map(
      days.map(({ id, buses, _count }) => {
        const capacity = buses.reduce((total, bus) => total + bus.capacity, 0);

        return [id, Math.max(0, capacity - _count.eventPassengerDays)];
      }),
    );
  }

  private toPendingPassengerResponse(ep: {
    id: string;
    totalAmount: Prisma.Decimal;
    paidAmount: Prisma.Decimal;
    paymentStatus: string;
    passenger: { name: string };
  }): DashboardPendingPassenger {
    return {
      id: ep.id,
      passengerName: ep.passenger.name,
      totalAmount: formatMoney(ep.totalAmount),
      paidAmount: formatMoney(ep.paidAmount),
      pendingAmount: subtractMoney(ep.totalAmount, ep.paidAmount),
      paymentStatus: ep.paymentStatus,
    };
  }
}
