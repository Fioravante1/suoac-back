import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { SeatAllocationService } from '../buses/seat-allocation.service';
import {
  canExportSensitivePassengerData,
  checkCircuitOwnership,
  checkCongregationPermission,
  getUserCongregationIds,
  isCircuitRole,
} from '../common/authorization/circuit-ownership.util';
import { resolveCongregationScope } from '../common/authorization/congregation-scope.util';
import { EncryptionService } from '../common/encryption/encryption.service';
import { PASSENGER_LIST_EXPORT_MAX_PASSENGERS, type ExportFormat } from '../common/export/export.constants';
import { addMoney, compareMoney, formatMoney, multiplyMoney, subtractMoney } from '../common/money/money.util';
import { paymentStatusFromAmounts } from '../common/money/payment-status.util';
import type {
  CongregationPdfBlock,
  DayPdfBlock,
  PassengerListPdfData,
  PassengerListVariant,
  PassengerPdfRow,
} from '../common/pdf/interfaces/passenger-list-pdf.interface';
import { PdfService } from '../common/pdf/pdf.service';
import { XlsxService } from '../common/xlsx/xlsx.service';
import { formatPhone } from '../common/phone/phone.util';
import { isRgFormat, isShortRgFormat, normalizeRg } from '../common/validators/rg.util';
import { CongregationEventStatusService } from '../congregation-event-status/congregation-event-status.service';
import type { Prisma } from '../generated/prisma/client';
import { EventDayStatus, EventStatus, EventType, PaymentStatus } from '../generated/prisma/enums';
import { assertCongregationParticipates, EVENT_PARTICIPATING_CONGREGATIONS } from '../events/event-participation.util';
import { lockEvent, lockEventShared } from '../events/event-lock.util';
import { composeEventTitle } from '../events/event-type.util';
import { PassengersService } from '../passengers/passengers.service';
import { PrismaService } from '../prisma/prisma.service';
import { lockEventPassenger } from './event-passenger-lock.util';
import type { CreateEventPassengerDto } from './dto/create-event-passenger.dto';
import type { DaysMatchMode, EventPassengerQueryDto, EventPassengerSort } from './dto/event-passenger-query.dto';
import type { UpdateEventPassengerDaysDto } from './dto/update-event-passenger-days.dto';
import type {
  EventPassengerDayResponse,
  EventPassengerDayFacet,
  EventPassengerFacets,
  EventPassengerStatusFacet,
  SeatResponse,
  EventPassengerFinancialSummary,
  EventPassengerResponse,
  PaginatedPassengerResponse,
} from './interfaces/event-passenger-response.interface';
import type { PassengerListExportResult } from './interfaces/passenger-list-export-result.interface';

/** Shape mínimo de inscrição carregada para montar os blocos do PDF de inscritos. */
interface PdfEnrollment {
  observations: string | null;
  passenger: { name: string; rgEncrypted: string; phone: string | null };
  congregation: { name: string; code: string; circuit: { name: string } };
  eventPassengerDays: Array<{ eventDayId: string }>;
}

/** Metadados do export registrados no audit log (sem dados de passageiros). */
interface PassengerListExportAuditMetadata {
  eventId: string;
  circuitId: string;
  congregationId: string | null;
  variant: PassengerListVariant;
  totalPassengers: number;
}

/** Dias da inscrição com o necessário para montar a poltrona na resposta. */
const ENROLLMENT_DAYS = {
  include: { eventDay: true, bus: { select: { number: true } } },
} satisfies Prisma.EventPassenger$eventPassengerDaysArgs;

const ENROLLMENT_WITH_SEATS = {
  passenger: true,
  eventPassengerDays: ENROLLMENT_DAYS,
} satisfies Prisma.EventPassengerInclude;

const ENROLLMENT_LIST_ITEM = {
  passenger: true,
  congregation: { select: { name: true } },
  eventPassengerDays: ENROLLMENT_DAYS,
} satisfies Prisma.EventPassengerInclude;

type EnrollmentListItem = Prisma.EventPassengerGetPayload<{ include: typeof ENROLLMENT_LIST_ITEM }>;

/** Inscrição sem poltrona em ao menos um dia ativo; dia cancelado não conta. */
const WITHOUT_SEAT_WHERE = {
  eventPassengerDays: { some: { busId: null, eventDay: { status: EventDayStatus.ACTIVE } } },
} satisfies Prisma.EventPassengerWhereInput;

/** Todas terminam no `id`: sem desempate único, a mesma inscrição se repete ou some entre páginas. */
const ENROLLMENT_ORDER_BY = {
  name: [{ passenger: { name: 'asc' } }, { id: 'asc' }],
  congregation: [{ congregation: { name: 'asc' } }, { passenger: { name: 'asc' } }, { id: 'asc' }],
  recent: [{ createdAt: 'desc' }, { id: 'asc' }],
} satisfies Record<Exclude<EventPassengerSort, 'openAmount'>, Prisma.EventPassengerOrderByWithRelationInput[]>;

/** Recortes da listagem: o da própria lista e os de cada facet. */
interface EnrollmentListWheres {
  list: Prisma.EventPassengerWhereInput;
  byStatus: Prisma.EventPassengerWhereInput;
  byDay: Prisma.EventPassengerWhereInput;
  withoutSeat: Prisma.EventPassengerWhereInput;
}

type EnrollmentWithSeats = Prisma.EventPassengerGetPayload<{ include: typeof ENROLLMENT_WITH_SEATS }>;
const LOCKED_EVENT_INCLUDE = {
  eventDays: true,
  ...EVENT_PARTICIPATING_CONGREGATIONS,
} satisfies Prisma.EventInclude;

type LockedEvent = Prisma.EventGetPayload<{ include: typeof LOCKED_EVENT_INCLUDE }>;

@Injectable()
export class EventPassengersService {
  private readonly logger = new Logger(EventPassengersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly passengersService: PassengersService,
    private readonly encryption: EncryptionService,
    private readonly congregationEventStatusService: CongregationEventStatusService,
    private readonly auditLogService: AuditLogService,
    private readonly seatAllocationService: SeatAllocationService,
    private readonly pdfService: PdfService,
    private readonly xlsxService: XlsxService,
  ) {}

  async create(eventId: string, user: JwtPayload, dto: CreateEventPassengerDto): Promise<EventPassengerResponse> {
    this.validateCreateInput(dto);

    if (dto.payment && dto.exemptionReason) {
      throw new UnprocessableEntityException('Passageiro isento não pode ter pagamento');
    }

    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      include: { eventDays: true, ...EVENT_PARTICIPATING_CONGREGATIONS },
    });

    if (!event) {
      this.logger.warn(`Evento não encontrado — id=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);
    this.ensureEventOpen(event.status);
    this.checkDeadlinePermission(event.registrationDeadline, user.role);

    let resolved: { passengerId: string; congregationId: string; rgHash: string };

    if (dto.passengerId) {
      resolved = await this.resolveExistingPassenger(dto.passengerId, user);
      checkCongregationPermission(user, resolved.congregationId, 'passageiros');
      assertCongregationParticipates(event, resolved.congregationId);
      await this.congregationEventStatusService.ensureNotFinalized(
        eventId,
        resolved.congregationId,
        user,
        'inscrições',
      );
    } else {
      const congregationId = this.resolveInlineCongregation(user, dto.congregationId);
      assertCongregationParticipates(event, congregationId);
      await this.congregationEventStatusService.ensureNotFinalized(eventId, congregationId, user, 'inscrições');
      resolved = await this.resolveInlinePassenger(user, congregationId, dto);
    }

    // Recusa cedo, sem travar o evento; quem garante a unicidade é a mesma conferência dentro da transação.
    await this.ensureNotEnrolled(this.prisma.client, eventId, resolved.passengerId, resolved.rgHash);

    const created = await this.prisma.client.$transaction((tx) => this.enroll(tx, eventId, dto, resolved, user));

    this.logger.log(
      `Passageiro inscrito no evento — id=${created.id}, eventId=${eventId}, passengerId=${resolved.passengerId}, payment=${dto.payment?.amount ?? 0}`,
    );
    return this.toResponse(created);
  }

  /**
   * Grava a inscrição, o pagamento inicial e as poltronas de cada dia. Status, preço, dias e
   * participação da congregação são lidos com o evento travado: uma mudança no meio não pode deixar
   * poltrona em dia cancelado nem inscrito de congregação que saiu do evento. Falta de vaga não
   * é erro, a pessoa fica inscrita sem poltrona.
   *
   * A trava é exclusiva porque nenhuma constraint impede o mesmo RG em duas congregações: só uma
   * inscrição por vez confere e grava no evento, mesmo em dias diferentes.
   */
  private async enroll(
    tx: Prisma.TransactionClient,
    eventId: string,
    dto: CreateEventPassengerDto,
    resolved: { passengerId: string; congregationId: string },
    user: JwtPayload,
  ): Promise<EnrollmentWithSeats> {
    await lockEvent(tx, eventId);

    const event = await this.loadLockedOpenEvent(tx, eventId);
    assertCongregationParticipates(event, resolved.congregationId);

    const passenger = await tx.passenger.findUnique({
      where: { id: resolved.passengerId },
      select: { rgHash: true },
    });

    if (!passenger) {
      this.logger.warn(`Passageiro removido durante a inscrição — id=${resolved.passengerId}`);
      throw new NotFoundException('Passageiro não encontrado');
    }

    await this.ensureNotEnrolled(tx, eventId, resolved.passengerId, passenger.rgHash);

    const activeDays = event.eventDays.filter((d) => d.status === EventDayStatus.ACTIVE);
    const selectedDayIds = this.resolveSelectedDays(event.type, activeDays, dto.dayIds);
    const totalAmount = multiplyMoney(event.ticketPrice, selectedDayIds.length);

    if (dto.payment) {
      this.validateInitialPayment(dto.payment, totalAmount, event.paymentDeadline, user.role);
    }

    const paidAmount = dto.payment?.amount ?? 0;
    const paymentStatus = dto.exemptionReason
      ? PaymentStatus.EXEMPT
      : paymentStatusFromAmounts(paidAmount, totalAmount);

    await this.seatAllocationService.lockDays(tx, selectedDayIds);

    const { id } = await tx.eventPassenger.create({
      data: {
        totalAmount,
        paidAmount,
        paymentStatus,
        exemptionReason: dto.exemptionReason ?? null,
        observations: dto.observations ?? null,
        eventId,
        passengerId: resolved.passengerId,
        congregationId: resolved.congregationId,
        registeredById: user.sub,
        eventPassengerDays: {
          create: selectedDayIds.map((dayId) => ({ eventDayId: dayId })),
        },
      },
      select: { id: true },
    });

    await this.seatAllocationService.fillFreeSeats(tx, selectedDayIds, 'REGISTRATION', user.sub);

    const enrollment = await tx.eventPassenger.findUniqueOrThrow({ where: { id }, include: ENROLLMENT_WITH_SEATS });

    await tx.auditLog.create({
      data: this.auditLogService.buildCreateData('CREATE', 'EventPassenger', id, user.sub, {
        oldValues: null,
        newValues: enrollment as unknown as Record<string, unknown>,
      }),
    });

    if (dto.payment) {
      await this.createInitialPayment(tx, id, dto.payment, user);
    }

    return enrollment;
  }

  /** Recusa com `409` a pessoa já inscrita e o RG já inscrito no evento por outro cadastro. */
  private async ensureNotEnrolled(
    db: Prisma.TransactionClient,
    eventId: string,
    passengerId: string,
    rgHash: string,
  ): Promise<void> {
    const existingEnrollment = await db.eventPassenger.findUnique({
      where: { eventId_passengerId: { eventId, passengerId } },
    });

    if (existingEnrollment) {
      this.logger.warn(`Passageiro já inscrito no evento — eventId=${eventId}, passengerId=${passengerId}`);
      throw new ConflictException('Passageiro já inscrito neste evento');
    }

    const crossCongregation = await db.eventPassenger.findFirst({
      where: { eventId, passenger: { rgHash }, NOT: { passengerId } },
    });

    if (crossCongregation) {
      this.logger.warn(`RG duplicado cross-congregation — eventId=${eventId}, passengerId=${passengerId}`);
      throw new ConflictException('Já existe um passageiro com este RG inscrito neste evento');
    }
  }

  async findByEvent(
    eventId: string,
    user: JwtPayload,
    query: EventPassengerQueryDto,
  ): Promise<PaginatedPassengerResponse> {
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      include: EVENT_PARTICIPATING_CONGREGATIONS,
    });

    if (!event) {
      this.logger.warn(`Evento não encontrado — id=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const isCircuit = isCircuitRole(user.role);

    this.logger.debug(`Listando inscrições — eventId=${eventId}, page=${page}, limit=${limit}`);

    // Escopo de congregação: roles de congregação ficam restritas à própria; roles de circuito
    // podem filtrar por uma congregação do circuito (validada). Reusa o mesmo helper do export.
    const congregationScope = await resolveCongregationScope(this.prisma, user, event.circuitId, query.congregationId);

    if (congregationScope) {
      assertCongregationParticipates(event, congregationScope);
    }

    // Valida que os dias informados pertencem ao evento (422 caso contrário).
    const eventDayIds =
      query.eventDayIds && query.eventDayIds.length > 0
        ? await this.validateEventDaysFilter(eventId, query.eventDayIds)
        : undefined;

    // baseWhere = escopo (evento + congregação) — usado no financialSummary.
    const baseWhere: Prisma.EventPassengerWhereInput = {
      eventId,
      ...(congregationScope ? { congregationId: congregationScope } : {}),
    };

    const wheres = this.buildListWheres(baseWhere, query, eventDayIds);

    const [data, total, financialSummary, facets] = await Promise.all([
      this.findEnrollmentPage(wheres.list, query.sort ?? 'name', page, limit),
      this.prisma.client.eventPassenger.count({ where: wheres.list }),
      this.buildFinancialSummary(baseWhere),
      this.buildFacets(eventId, wheres),
    ]);

    return {
      data: data.map((ep) => this.toResponse(ep, isCircuit ? ep.congregation.name : undefined)),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
      financialSummary,
      facets,
    };
  }

  /** Monta os recortes da lista e das facets a partir do escopo (evento + congregação). */
  private buildListWheres(
    baseWhere: Prisma.EventPassengerWhereInput,
    query: EventPassengerQueryDto,
    eventDayIds?: string[],
  ): EnrollmentListWheres {
    const searchWhere = { ...baseWhere, ...this.buildSearchFilter(query) };
    const daysWhere = { ...searchWhere, ...this.buildDaysFilter(eventDayIds, query.daysMatch) };
    // `AND` por fora: o filtro de dias também usa `eventPassengerDays` e seria sobrescrito.
    const withoutSeat = { AND: [daysWhere, WITHOUT_SEAT_WHERE] };
    const byStatus = query.withoutSeat ? withoutSeat : daysWhere;

    return {
      list: { ...byStatus, ...(query.paymentStatus ? { paymentStatus: query.paymentStatus } : {}) },
      byStatus,
      byDay: searchWhere,
      withoutSeat,
    };
  }

  /**
   * `q` casa RG completo (pelo hash) ou nome parcial, e prevalece sobre `name`, que é só nome. Vazio,
   * `q` conta como não informado. RG curto demais para se distinguir de um nome busca pelos dois.
   */
  private buildSearchFilter({ q, name }: EventPassengerQueryDto): Prisma.EventPassengerWhereInput {
    if (q && isRgFormat(q)) {
      return { passenger: this.buildRgFilter(q) };
    }

    if (q && isShortRgFormat(q)) {
      return { passenger: { OR: [this.buildRgFilter(q), this.buildNameFilter(q)] } };
    }

    const partialName = q || name;

    return partialName ? { passenger: this.buildNameFilter(partialName) } : {};
  }

  private buildRgFilter(rg: string): Prisma.PassengerWhereInput {
    return { rgHash: this.encryption.hash(normalizeRg(rg)) };
  }

  private buildNameFilter(partialName: string): Prisma.PassengerWhereInput {
    return { name: { contains: partialName, mode: 'insensitive' } };
  }

  private buildDaysFilter(eventDayIds?: string[], daysMatch?: DaysMatchMode): Prisma.EventPassengerWhereInput {
    if (!eventDayIds) {
      return {};
    }

    if (daysMatch === 'all') {
      return { AND: eventDayIds.map((eventDayId) => ({ eventPassengerDays: { some: { eventDayId } } })) };
    }

    return { eventPassengerDays: { some: { eventDayId: { in: eventDayIds } } } };
  }

  private async findEnrollmentPage(
    where: Prisma.EventPassengerWhereInput,
    sort: EventPassengerSort,
    page: number,
    limit: number,
  ): Promise<EnrollmentListItem[]> {
    const skip = (page - 1) * limit;

    if (sort === 'openAmount') {
      return this.findEnrollmentPageByOpenAmount(where, skip, limit);
    }

    return this.prisma.client.eventPassenger.findMany({
      where,
      orderBy: ENROLLMENT_ORDER_BY[sort],
      skip,
      take: limit,
      include: ENROLLMENT_LIST_ITEM,
    });
  }

  /**
   * O valor em aberto é calculado, e o `orderBy` do Prisma só aceita coluna. O recorte continua
   * saindo do mesmo `where` das outras ordenações, para que escopo e filtros não sejam reescritos
   * em SQL: a query crua recebe os IDs já filtrados e só ordena e pagina.
   */
  private async findEnrollmentPageByOpenAmount(
    where: Prisma.EventPassengerWhereInput,
    skip: number,
    limit: number,
  ): Promise<EnrollmentListItem[]> {
    const matches = await this.prisma.client.eventPassenger.findMany({ where, select: { id: true } });

    if (matches.length === 0) {
      return [];
    }

    const matchIds = matches.map(({ id }) => id);
    const pageRows = await this.prisma.client.$queryRaw<Array<{ id: string }>>`
      SELECT ep.id
      FROM event_passengers ep
      JOIN passengers p ON p.id = ep.passenger_id
      WHERE ep.id = ANY(${matchIds}::uuid[])
      ORDER BY
        CASE WHEN ep.payment_status = 'EXEMPT' THEN 0 ELSE GREATEST(0, ep.total_amount - ep.paid_amount) END DESC,
        lower(p.name) ASC,
        ep.id ASC
      LIMIT ${limit} OFFSET ${skip}
    `;
    const pageIds = pageRows.map(({ id }) => id);

    const enrollments = await this.prisma.client.eventPassenger.findMany({
      where: { id: { in: pageIds } },
      include: ENROLLMENT_LIST_ITEM,
    });
    const enrollmentById = new Map(enrollments.map((enrollment) => [enrollment.id, enrollment]));

    // Inscrição removida entre as duas leituras fica de fora.
    return pageIds.flatMap((id) => enrollmentById.get(id) ?? []);
  }

  private async buildFacets(eventId: string, wheres: EnrollmentListWheres): Promise<EventPassengerFacets> {
    const [byStatus, byDay, withoutSeat] = await Promise.all([
      this.buildStatusFacets(wheres.byStatus),
      this.buildDayFacets(eventId, wheres.byDay),
      this.prisma.client.eventPassenger.count({ where: wheres.withoutSeat }),
    ]);

    return { byStatus, byDay, withoutSeat };
  }

  private async buildStatusFacets(where: Prisma.EventPassengerWhereInput): Promise<EventPassengerFacets['byStatus']> {
    const breakdown = await this.prisma.client.eventPassenger.groupBy({
      by: ['paymentStatus'],
      where,
      _count: true,
      _sum: { totalAmount: true, paidAmount: true },
    });

    const toFacet = (status: PaymentStatus): EventPassengerStatusFacet => {
      const entry = breakdown.find(({ paymentStatus }) => paymentStatus === status);

      return {
        count: entry?._count ?? 0,
        totalAmount: formatMoney(entry?._sum.totalAmount),
        paidAmount: formatMoney(entry?._sum.paidAmount),
        openAmount: this.calculateOpenAmount(status, entry?._sum),
      };
    };

    return {
      [PaymentStatus.PENDING]: toFacet(PaymentStatus.PENDING),
      [PaymentStatus.PARTIAL]: toFacet(PaymentStatus.PARTIAL),
      [PaymentStatus.PAID]: toFacet(PaymentStatus.PAID),
      [PaymentStatus.EXEMPT]: toFacet(PaymentStatus.EXEMPT),
    };
  }

  /**
   * Isento não deve nada. Pago a mais também não: só acontece em `PAID`, em que ninguém deve, e por
   * isso zerar a soma negativa equivale a zerar inscrição por inscrição.
   */
  private calculateOpenAmount(
    status: PaymentStatus,
    sums?: { totalAmount: Prisma.Decimal | null; paidAmount: Prisma.Decimal | null },
  ): string {
    const openAmount = subtractMoney(sums?.totalAmount, sums?.paidAmount);

    if (status === PaymentStatus.EXEMPT || compareMoney(openAmount, 0) < 0) {
      return formatMoney(0);
    }

    return openAmount;
  }

  /**
   * O total e a contagem por dia saem do mesmo snapshot (`RepeatableRead`): uma inscrição gravada
   * entre as duas leituras faria `going` passar do total e `notGoing` ficar negativo.
   */
  private async buildDayFacets(
    eventId: string,
    where: Prisma.EventPassengerWhereInput,
  ): Promise<EventPassengerDayFacet[]> {
    const [total, activeDays] = await this.prisma.client.$transaction(
      [
        this.prisma.client.eventPassenger.count({ where }),
        this.prisma.client.eventDay.findMany({
          where: { eventId, status: EventDayStatus.ACTIVE },
          orderBy: { dayNumber: 'asc' },
          select: {
            id: true,
            dayNumber: true,
            label: true,
            _count: { select: { eventPassengerDays: { where: { eventPassenger: where } } } },
          },
        }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );

    return activeDays.map((day) => ({
      eventDayId: day.id,
      dayNumber: day.dayNumber,
      label: day.label,
      going: day._count.eventPassengerDays,
      notGoing: total - day._count.eventPassengerDays,
    }));
  }

  async exportPdf(
    circuitId: string,
    eventId: string,
    user: JwtPayload,
    dto: { congregationId?: string; variant: PassengerListVariant },
  ): Promise<PassengerListExportResult> {
    const { data, congregationCode, auditMetadata } = await this.preparePassengerListExport(
      circuitId,
      eventId,
      user,
      dto,
    );

    // Gera o binário antes de registrar o export (audit só após o arquivo existir).
    const buffer = await this.pdfService.generatePassengerList(data);
    this.recordPassengerListExport('pdf', 'EventPassengerPdf', user.sub, auditMetadata);

    return { buffer, congregationCode };
  }

  async exportXlsx(
    circuitId: string,
    eventId: string,
    user: JwtPayload,
    dto: { congregationId?: string; variant: PassengerListVariant },
  ): Promise<PassengerListExportResult> {
    const { data, congregationCode, auditMetadata } = await this.preparePassengerListExport(
      circuitId,
      eventId,
      user,
      dto,
    );

    const buffer = await this.xlsxService.generatePassengerList(data);
    this.recordPassengerListExport('xlsx', 'EventPassengerXlsx', user.sub, auditMetadata);

    return { buffer, congregationCode };
  }

  /**
   * Busca + autoriza + monta o `PassengerListPdfData` compartilhado por PDF e XLSX.
   * Não registra log/audit — isso fica a cargo do chamador, **após** gerar o binário.
   */
  private async preparePassengerListExport(
    circuitId: string,
    eventId: string,
    user: JwtPayload,
    dto: { congregationId?: string; variant: PassengerListVariant },
  ): Promise<{
    data: PassengerListPdfData;
    congregationCode?: string;
    auditMetadata: PassengerListExportAuditMetadata;
  }> {
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      include: { circuit: true, eventDays: { orderBy: { dayNumber: 'asc' } }, ...EVENT_PARTICIPATING_CONGREGATIONS },
    });

    if (!event) {
      this.logger.warn(`Evento não encontrado — id=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    // Evento de outro circuito → NotFound (não revela que existe em outro circuito)
    if (event.circuitId !== circuitId) {
      this.logger.warn(`Evento fora do circuito do path — eventId=${eventId}, circuitId=${circuitId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    const { variant } = dto;

    // Variante `carrier` expõe RG → restrita a roles de circuito.
    if (variant === 'carrier' && !canExportSensitivePassengerData(user.role)) {
      this.logger.warn(`Tentativa de exportar RG sem permissão — userId=${user.sub}, role=${user.role}`);
      throw new ForbiddenException('Sem permissão para exportar dados sensíveis (RG)');
    }

    const effectiveCongregationId = await resolveCongregationScope(
      this.prisma,
      user,
      event.circuitId,
      dto.congregationId,
    );

    if (effectiveCongregationId) {
      assertCongregationParticipates(event, effectiveCongregationId);
    }

    const where: Prisma.EventPassengerWhereInput = {
      eventId,
      ...(effectiveCongregationId ? { congregationId: effectiveCongregationId } : {}),
    };

    const total = await this.prisma.client.eventPassenger.count({ where });

    if (total > PASSENGER_LIST_EXPORT_MAX_PASSENGERS) {
      throw new UnprocessableEntityException(
        `O evento possui ${total} inscritos. Exporte por congregação usando o parâmetro congregationId.`,
      );
    }

    const requester = await this.prisma.client.user.findUnique({
      where: { id: user.sub },
      select: { name: true },
    });
    const generatedByName = requester?.name ?? 'Usuário desconhecido';

    const enrollments = await this.prisma.client.eventPassenger.findMany({
      where,
      orderBy: [{ congregation: { name: 'asc' } }, { passenger: { name: 'asc' } }],
      include: {
        passenger: true,
        congregation: { include: { circuit: true } },
        eventPassengerDays: { select: { eventDayId: true } },
      },
    });

    const multiDay = event.eventDays.length > 1;

    const data: PassengerListPdfData = {
      eventTitle: composeEventTitle(event.type, event.title),
      eventVenue: event.venue,
      // O evento do formulário novo não tem cidade nem estado: vale os do circuito.
      eventCity: event.city ?? event.circuit.city,
      eventState: event.state ?? event.circuit.state,
      circuitName: event.circuit.name,
      generatedAt: new Date(),
      generatedByName,
      variant,
      multiDay,
      days: this.buildDayBlocks(enrollments, event.eventDays, multiDay, variant),
    };

    let congregationCode: string | undefined;
    if (effectiveCongregationId) {
      congregationCode =
        enrollments[0]?.congregation.code ??
        (
          await this.prisma.client.congregation.findUnique({
            where: { id: effectiveCongregationId },
            select: { code: true },
          })
        )?.code;
    }

    return {
      data,
      congregationCode,
      auditMetadata: {
        eventId,
        circuitId,
        congregationId: effectiveCongregationId ?? null,
        variant,
        totalPassengers: total,
      },
    };
  }

  /** Loga e grava o audit log de um export de listagem de inscritos (fire-and-forget). */
  private recordPassengerListExport(
    format: ExportFormat,
    entityType: string,
    userId: string,
    metadata: PassengerListExportAuditMetadata,
  ): void {
    this.logger.log(
      `Listagem de inscritos exportada — eventId=${metadata.eventId}, format=${format}, total=${metadata.totalPassengers}, variant=${metadata.variant}`,
    );

    void this.auditLogService
      .log('EXPORT', entityType, metadata.eventId, userId, {
        oldValues: null,
        newValues: { ...metadata, format },
      })
      .catch((err: unknown) => this.logger.error({ err }, 'Falha ao gravar audit log de export'));
  }

  /**
   * Valida que todos os dias informados no filtro pertencem ao evento. UUIDs
   * malformados já foram barrados na DTO (400); aqui, um UUID válido que não
   * pertence ao evento é semanticamente inválido → 422. Dias cancelados são
   * aceitos (operação de leitura). Retorna os IDs deduplicados validados.
   */
  private async validateEventDaysFilter(eventId: string, requestedDayIds: string[]): Promise<string[]> {
    const uniqueDayIds = [...new Set(requestedDayIds)];

    const eventDays = await this.prisma.client.eventDay.findMany({
      where: { eventId, id: { in: uniqueDayIds } },
      select: { id: true },
    });

    const foundIds = new Set(eventDays.map((d) => d.id));
    const invalidDayId = uniqueDayIds.find((id) => !foundIds.has(id));

    if (invalidDayId) {
      throw new UnprocessableEntityException(`Dia não pertence ao evento: ${invalidDayId}`);
    }

    return uniqueDayIds;
  }

  /**
   * Monta os blocos do PDF respeitando o agrupamento por dia:
   * - Evento de dia único: um único bloco com as congregações (cabeçalho de dia
   *   não é renderizado pelo PdfService).
   * - Evento multi-dia (congresso): um bloco por dia que tem inscritos, na ordem
   *   de `dayNumber`. Um passageiro que vai em mais de um dia aparece em cada um.
   */
  private buildDayBlocks(
    enrollments: PdfEnrollment[],
    eventDays: Array<{ id: string; dayNumber: number; label: string; date: Date }>,
    multiDay: boolean,
    variant: PassengerListVariant,
  ): DayPdfBlock[] {
    if (!multiDay) {
      const [firstDay] = eventDays;
      return [
        {
          dayNumber: firstDay?.dayNumber ?? 1,
          label: firstDay?.label ?? '',
          date: firstDay?.date ?? new Date(),
          congregations: this.groupByCongregation(enrollments, variant),
        },
      ];
    }

    const blocks: DayPdfBlock[] = [];
    for (const day of eventDays) {
      const dayEnrollments = enrollments.filter((ep) => ep.eventPassengerDays.some((d) => d.eventDayId === day.id));
      if (dayEnrollments.length === 0) {
        continue;
      }
      blocks.push({
        dayNumber: day.dayNumber,
        label: day.label,
        date: day.date,
        congregations: this.groupByCongregation(dayEnrollments, variant),
      });
    }

    return blocks;
  }

  private groupByCongregation(enrollments: PdfEnrollment[], variant: PassengerListVariant): CongregationPdfBlock[] {
    const blocks = new Map<string, CongregationPdfBlock>();

    for (const ep of enrollments) {
      const key = ep.congregation.code;
      let block = blocks.get(key);
      if (!block) {
        block = {
          congregationName: ep.congregation.name,
          congregationCode: ep.congregation.code,
          circuitName: ep.congregation.circuit.name,
          passengers: [],
        };
        blocks.set(key, block);
      }

      const row: PassengerPdfRow = {
        index: block.passengers.length + 1,
        name: ep.passenger.name,
        rg: variant === 'carrier' ? this.encryption.decrypt(ep.passenger.rgEncrypted) : null,
        phone: variant === 'boarding' ? ep.passenger.phone : null,
        observations: ep.observations,
      };
      block.passengers.push(row);
    }

    return [...blocks.values()];
  }

  async findOne(id: string, user: JwtPayload): Promise<EventPassengerResponse> {
    const ep = await this.prisma.client.eventPassenger.findUnique({
      where: { id },
      include: {
        event: { select: { circuitId: true } },
        passenger: true,
        eventPassengerDays: ENROLLMENT_DAYS,
      },
    });

    if (!ep) {
      this.logger.warn(`Inscrição não encontrada — id=${id}`);
      throw new NotFoundException('Inscrição não encontrada');
    }

    checkCircuitOwnership(user, ep.event.circuitId);
    checkCongregationPermission(user, ep.congregationId, 'passageiros');

    return this.toResponse(ep);
  }

  async updateDays(id: string, dto: UpdateEventPassengerDaysDto, user: JwtPayload): Promise<EventPassengerResponse> {
    const ep = await this.prisma.client.eventPassenger.findUnique({
      where: { id },
      include: {
        event: { include: { eventDays: true, ...EVENT_PARTICIPATING_CONGREGATIONS } },
        passenger: true,
      },
    });

    if (!ep) {
      this.logger.warn(`Inscrição não encontrada — id=${id}`);
      throw new NotFoundException('Inscrição não encontrada');
    }

    checkCircuitOwnership(user, ep.event.circuitId);
    checkCongregationPermission(user, ep.congregationId, 'passageiros');
    assertCongregationParticipates(ep.event, ep.congregationId);
    this.ensureEventOpen(ep.event.status);
    await this.congregationEventStatusService.ensureNotFinalized(ep.eventId, ep.congregationId, user, 'inscrições');

    const { previous, updated } = await this.prisma.client.$transaction((tx) => this.replaceDays(tx, ep, dto, user));

    this.logger.log(`Dias da inscrição atualizados — id=${id}, days=${dto.dayIds.length}`);
    void this.auditLogService
      .log('UPDATE', 'EventPassenger', id, user.sub, {
        oldValues: previous as unknown as Record<string, unknown>,
        newValues: updated as unknown as Record<string, unknown>,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: id }, 'Falha ao gravar audit log'));
    return this.toResponse(updated);
  }

  /**
   * Troca os dias mexendo só na diferença: os mantidos conservam poltrona e check-in, a vaga dos
   * removidos vai para quem espera há mais tempo e os incluídos recebem a primeira poltrona livre.
   * A diferença e o valor pago são lidos com a inscrição travada, porque outra edição ou um pagamento
   * pode ter acontecido no meio.
   */
  private async replaceDays(
    tx: Prisma.TransactionClient,
    target: { id: string; eventId: string },
    dto: UpdateEventPassengerDaysDto,
    user: JwtPayload,
  ): Promise<{ previous: EnrollmentWithSeats; updated: EnrollmentWithSeats }> {
    const { id, eventId } = target;
    const event = await this.loadLockedOpenEvent(tx, eventId);
    const activeDayIds = new Set(event.eventDays.filter((d) => d.status === EventDayStatus.ACTIVE).map((d) => d.id));
    const invalidDayId = dto.dayIds.find((dayId) => !activeDayIds.has(dayId));

    if (invalidDayId) {
      throw new UnprocessableEntityException(`Dia inválido ou cancelado: ${invalidDayId}`);
    }

    const previous = await this.loadLockedEnrollment(tx, id);
    const currentDayIds = previous.eventPassengerDays.map((day) => day.eventDayId);
    const removedDayIds = currentDayIds.filter((dayId) => !dto.dayIds.includes(dayId));
    const addedDayIds = dto.dayIds.filter((dayId) => !currentDayIds.includes(dayId));
    const changedDayIds = [...removedDayIds, ...addedDayIds];

    const totalAmount = multiplyMoney(event.ticketPrice, dto.dayIds.length);
    const isExempt = previous.paymentStatus === PaymentStatus.EXEMPT;
    const paymentStatus = isExempt ? PaymentStatus.EXEMPT : paymentStatusFromAmounts(previous.paidAmount, totalAmount);

    if (!isExempt && compareMoney(previous.paidAmount, totalAmount) > 0) {
      this.logger.warn(
        `Crédito detectado após alteração de dias — id=${id}, paidAmount=${formatMoney(previous.paidAmount)}, newTotalAmount=${totalAmount}`,
      );
    }

    await this.seatAllocationService.lockDays(tx, changedDayIds);
    await tx.eventPassengerDay.deleteMany({ where: { eventPassengerId: id, eventDayId: { in: removedDayIds } } });
    await tx.eventPassengerDay.createMany({
      data: addedDayIds.map((eventDayId) => ({ eventPassengerId: id, eventDayId })),
    });
    await tx.eventPassenger.update({ where: { id }, data: { totalAmount, paymentStatus } });
    await this.seatAllocationService.fillFreeSeats(tx, changedDayIds, 'REGISTRATION', user.sub);

    const updated = await tx.eventPassenger.findUniqueOrThrow({ where: { id }, include: ENROLLMENT_WITH_SEATS });

    return { previous, updated };
  }

  async remove(id: string, user: JwtPayload): Promise<void> {
    const ep = await this.prisma.client.eventPassenger.findUnique({
      where: { id },
      include: { event: { include: EVENT_PARTICIPATING_CONGREGATIONS } },
    });

    if (!ep) {
      this.logger.warn(`Inscrição não encontrada — id=${id}`);
      throw new NotFoundException('Inscrição não encontrada');
    }

    checkCircuitOwnership(user, ep.event.circuitId);
    checkCongregationPermission(user, ep.congregationId, 'passageiros');
    assertCongregationParticipates(ep.event, ep.congregationId);
    this.ensureEventOpen(ep.event.status);
    this.checkDeadlinePermission(ep.event.registrationDeadline, user.role);
    await this.congregationEventStatusService.ensureNotFinalized(ep.eventId, ep.congregationId, user, 'inscrições');

    const removed = await this.prisma.client.$transaction(async (tx) => {
      await this.loadLockedOpenEvent(tx, ep.eventId);

      const current = await this.loadLockedEnrollment(tx, id);
      const dayIds = current.eventPassengerDays.map((day) => day.eventDayId);

      await this.seatAllocationService.lockDays(tx, dayIds);
      await tx.eventPassenger.delete({ where: { id } });
      await this.seatAllocationService.fillFreeSeats(tx, dayIds, 'REGISTRATION', user.sub);

      return current;
    });

    this.logger.warn(
      `Inscrição removida (hard-delete) — id=${id}, eventId=${ep.eventId}, passengerId=${ep.passengerId}`,
    );
    void this.auditLogService
      .log('DELETE', 'EventPassenger', id, user.sub, {
        // Sem o cadastro da pessoa: o `passengerId` basta, e o cadastro continua existindo.
        oldValues: { ...removed, passenger: undefined },
        newValues: null,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: id }, 'Falha ao gravar audit log'));
  }

  private async buildFinancialSummary(
    baseWhere: Prisma.EventPassengerWhereInput,
  ): Promise<EventPassengerFinancialSummary> {
    const breakdown = await this.prisma.client.eventPassenger.groupBy({
      by: ['paymentStatus'],
      where: baseWhere,
      _count: true,
      _sum: { totalAmount: true, paidAmount: true },
    });

    let totalPassengers = 0;
    let totalExpected = '0.00';
    let totalReceived = '0.00';

    const statusToKey: Record<string, keyof EventPassengerFinancialSummary['byStatus']> = {
      [PaymentStatus.PAID]: 'paid',
      [PaymentStatus.PARTIAL]: 'partial',
      [PaymentStatus.PENDING]: 'pending',
      [PaymentStatus.EXEMPT]: 'exempt',
    };

    const byStatus = breakdown.reduce<EventPassengerFinancialSummary['byStatus']>(
      (acc, entry) => {
        totalPassengers += entry._count;
        if (entry.paymentStatus !== PaymentStatus.EXEMPT) {
          totalExpected = addMoney(totalExpected, entry._sum.totalAmount);
          totalReceived = addMoney(totalReceived, entry._sum.paidAmount);
        }
        const key = statusToKey[entry.paymentStatus];
        if (key) {
          acc[key] = entry._count;
        }
        return acc;
      },
      { paid: 0, partial: 0, pending: 0, exempt: 0 },
    );

    return {
      totalPassengers,
      totalExpected,
      totalReceived,
      totalPending: subtractMoney(totalExpected, totalReceived),
      byStatus,
    };
  }

  private validateInitialPayment(
    payment: { amount: number; paidAt: string },
    totalAmount: string,
    paymentDeadline: Date,
    role: string,
  ): void {
    const paidAtDate = new Date(payment.paidAt);
    if (paidAtDate > new Date()) {
      throw new UnprocessableEntityException('A data do pagamento não pode ser futura');
    }

    if (compareMoney(payment.amount, totalAmount) > 0) {
      throw new UnprocessableEntityException(`Valor do pagamento excede o total de R$ ${totalAmount}`);
    }

    if (new Date() > paymentDeadline && !isCircuitRole(role)) {
      throw new UnprocessableEntityException('O prazo de pagamento expirou');
    }
  }

  private async createInitialPayment(
    tx: Prisma.TransactionClient,
    eventPassengerId: string,
    payment: NonNullable<CreateEventPassengerDto['payment']>,
    user: JwtPayload,
  ): Promise<void> {
    const created = await tx.payment.create({
      data: {
        amount: payment.amount,
        paidAt: new Date(payment.paidAt),
        observations: payment.observations ?? null,
        eventPassengerId,
        registeredById: user.sub,
      },
    });

    await tx.auditLog.create({
      data: this.auditLogService.buildCreateData('CREATE', 'Payment', created.id, user.sub, {
        oldValues: null,
        newValues: created as unknown as Record<string, unknown>,
      }),
    });
  }

  /** Trava o evento contra mudança de status, preço e dias, e o lê já travado. Só aceita evento aberto. */
  private async loadLockedOpenEvent(tx: Prisma.TransactionClient, eventId: string): Promise<LockedEvent> {
    await lockEventShared(tx, eventId);

    const event = await tx.event.findUnique({ where: { id: eventId }, include: LOCKED_EVENT_INCLUDE });

    if (!event) {
      throw new NotFoundException('Evento não encontrado');
    }

    this.ensureEventOpen(event.status);

    return event;
  }

  /** Trava a inscrição contra outra edição, remoção ou pagamento, e a lê já travada. */
  private async loadLockedEnrollment(tx: Prisma.TransactionClient, id: string): Promise<EnrollmentWithSeats> {
    await lockEventPassenger(tx, id);

    const enrollment = await tx.eventPassenger.findUnique({ where: { id }, include: ENROLLMENT_WITH_SEATS });

    if (!enrollment) {
      throw new NotFoundException('Inscrição não encontrada');
    }

    return enrollment;
  }

  private validateCreateInput(dto: CreateEventPassengerDto): void {
    const hasPassengerId = dto.passengerId !== undefined;
    const hasInlineData = dto.name !== undefined || dto.rg !== undefined;

    if (hasPassengerId && hasInlineData) {
      throw new UnprocessableEntityException('Envie passengerId OU name+rg, não ambos');
    }

    if (!hasPassengerId && !hasInlineData) {
      throw new UnprocessableEntityException('Envie passengerId ou name+rg para identificar o passageiro');
    }

    if (hasInlineData && (!dto.name || !dto.rg)) {
      throw new UnprocessableEntityException('Ao criar passageiro inline, name e rg são obrigatórios');
    }
  }

  /**
   * O passageiro precisa ser do circuito de quem inscreve, e portanto do evento, que já
   * foi conferido. Os papéis do circuito passam pela checagem de congregação, e sem esta
   * o `passengerId` de outro circuito seria inscrito.
   */
  private async resolveExistingPassenger(
    passengerId: string,
    user: JwtPayload,
  ): Promise<{ passengerId: string; congregationId: string; rgHash: string }> {
    const passenger = await this.prisma.client.passenger.findUnique({
      where: { id: passengerId },
      include: { congregation: { select: { circuitId: true } } },
    });

    if (!passenger) {
      this.logger.warn(`Passageiro não encontrado — id=${passengerId}`);
      throw new NotFoundException('Passageiro não encontrado');
    }

    checkCircuitOwnership(user, passenger.congregation.circuitId);

    return { passengerId: passenger.id, congregationId: passenger.congregationId, rgHash: passenger.rgHash };
  }

  /**
   * Congregação do passageiro novo. Os papéis do circuito escolhem uma, que
   * `PassengersService.create` confere: 404 se não existe e 403 se é de outro circuito.
   * Sem escolha, vale a do usuário, quando ele tem: quem se cadastra pelo autocadastro
   * do circuito nasce ligado à própria congregação. Os da congregação cadastram na
   * própria, e pedir outra é 403.
   */
  private resolveInlineCongregation(user: JwtPayload, requestedCongregationId?: string): string {
    const circuitCongregationId = requestedCongregationId ?? user.congregationId;

    if (isCircuitRole(user.role) && circuitCongregationId) {
      return circuitCongregationId;
    }

    if (isCircuitRole(user.role)) {
      throw new UnprocessableEntityException('Informe a congregação do passageiro novo');
    }

    const allowedIds = getUserCongregationIds(user);
    const targetCongregationId = requestedCongregationId ?? user.congregationId ?? allowedIds[0];

    if (!targetCongregationId) {
      throw new ForbiddenException('Usuário de congregação sem congregação vinculada');
    }

    checkCongregationPermission(user, targetCongregationId, 'passageiros');

    return targetCongregationId;
  }

  private async resolveInlinePassenger(
    user: JwtPayload,
    congregationId: string,
    dto: CreateEventPassengerDto,
  ): Promise<{ passengerId: string; congregationId: string; rgHash: string }> {
    try {
      const created = await this.passengersService.create(
        congregationId,
        {
          name: dto.name!,
          rg: dto.rg!,
          phone: dto.phone,
        },
        user,
      );

      const passenger = await this.prisma.client.passenger.findUnique({
        where: { id: created.id },
      });

      return { passengerId: created.id, congregationId, rgHash: passenger!.rgHash };
    } catch (error) {
      if (!(error instanceof ConflictException)) {
        throw error;
      }

      const normalizedRg = normalizeRg(dto.rg!);
      const rgHash = this.encryption.hash(normalizedRg);

      const existing = await this.prisma.client.passenger.findUnique({
        where: { congregationId_rgHash: { congregationId, rgHash } },
      });

      if (!existing) {
        throw error;
      }

      return { passengerId: existing.id, congregationId: existing.congregationId, rgHash: existing.rgHash };
    }
  }

  private selectOnlyActiveDay(activeDays: Array<{ id: string }>): string[] {
    if (activeDays.length > 1) {
      throw new UnprocessableEntityException('dayIds é obrigatório para eventos de mais de um dia');
    }

    return [activeDays[0]!.id];
  }

  private resolveSelectedDays(
    eventType: string,
    activeDays: Array<{ id: string; status: string }>,
    dayIds?: string[],
  ): string[] {
    if (activeDays.length === 0) {
      throw new UnprocessableEntityException('O evento não possui dias ativos');
    }

    if (eventType === EventType.ASSEMBLY) {
      return [activeDays[0]!.id];
    }

    // Quem decide é a quantidade de dias ativos, não o tipo: com um só dia não há o que escolher.
    if (!dayIds?.length) {
      return this.selectOnlyActiveDay(activeDays);
    }

    const activeDayIds = new Set(activeDays.map((d) => d.id));
    const invalidDayId = dayIds.find((dayId) => !activeDayIds.has(dayId));

    if (invalidDayId) {
      throw new UnprocessableEntityException(`Dia inválido ou cancelado: ${invalidDayId}`);
    }

    return dayIds;
  }

  private toResponse(
    ep: {
      id: string;
      totalAmount: Prisma.Decimal;
      paidAmount: Prisma.Decimal;
      paymentStatus: string;
      exemptionReason: string | null;
      observations: string | null;
      eventId: string;
      congregationId: string;
      registeredById: string;
      createdAt: Date;
      updatedAt: Date;
      passenger: {
        id: string;
        name: string;
        rgEncrypted: string;
        phone: string | null;
      };
      eventPassengerDays: Array<{
        id: string;
        checkedIn: boolean;
        checkedInAt: Date | null;
        eventDayId: string;
        eventDay: {
          dayNumber: number;
          date: Date;
          label: string;
        };
        busId: string | null;
        seatNumber: number | null;
        bus: { number: number } | null;
      }>;
    },
    congregationName?: string,
  ): EventPassengerResponse {
    return {
      id: ep.id,
      passenger: {
        id: ep.passenger.id,
        name: ep.passenger.name,
        rg: this.encryption.decrypt(ep.passenger.rgEncrypted),
        phone: formatPhone(ep.passenger.phone),
      },
      totalAmount: formatMoney(ep.totalAmount),
      paidAmount: formatMoney(ep.paidAmount),
      paymentStatus: ep.paymentStatus,
      exemptionReason: ep.exemptionReason,
      observations: ep.observations,
      eventId: ep.eventId,
      congregationId: ep.congregationId,
      ...(congregationName !== undefined && { congregationName }),
      registeredById: ep.registeredById,
      createdAt: ep.createdAt,
      updatedAt: ep.updatedAt,
      days: ep.eventPassengerDays.map((d) => this.toDayResponse(d)),
    };
  }

  private toDayResponse(day: {
    id: string;
    checkedIn: boolean;
    checkedInAt: Date | null;
    eventDayId: string;
    eventDay: {
      dayNumber: number;
      date: Date;
      label: string;
    };
    busId: string | null;
    seatNumber: number | null;
    bus: { number: number } | null;
  }): EventPassengerDayResponse {
    return {
      id: day.id,
      eventDayId: day.eventDayId,
      dayNumber: day.eventDay.dayNumber,
      date: day.eventDay.date,
      label: day.eventDay.label,
      checkedIn: day.checkedIn,
      checkedInAt: day.checkedInAt,
      seat: this.toSeatResponse(day),
    };
  }

  private toSeatResponse(day: {
    busId: string | null;
    seatNumber: number | null;
    bus: { number: number } | null;
  }): SeatResponse | null {
    if (!day.busId || !day.bus || day.seatNumber === null) {
      return null;
    }

    return { busId: day.busId, busNumber: day.bus.number, seatNumber: day.seatNumber };
  }

  private ensureEventOpen(status: string): void {
    if (status !== EventStatus.OPEN) {
      throw new UnprocessableEntityException(
        `Operação permitida apenas para eventos com status OPEN. Status atual: ${status}`,
      );
    }
  }

  private checkDeadlinePermission(registrationDeadline: Date, role: string): void {
    if (new Date() > registrationDeadline && !isCircuitRole(role)) {
      throw new UnprocessableEntityException('O prazo de inscrição expirou');
    }
  }
}
