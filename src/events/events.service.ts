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
import { EVENT_ERROR_CODES, fieldErrorBody } from '../common/exceptions/field-error.util';
import { releaseSeats } from '../buses/seat-release.util';
import { checkCircuitOwnership, isCircuitRole } from '../common/authorization/circuit-ownership.util';
import type { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import type { EventDayResponse } from '../event-days/interfaces/event-day-response.interface';
import { Prisma } from '../generated/prisma/client';
import { EventDayStatus, EventStatus, EventType } from '../generated/prisma/enums';
import { buildEventDayLabel } from '../event-days/event-day-label.util';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateEventDayDto } from '../event-days/dto/create-event-day.dto';
import type { CreateEventDto } from './dto/create-event.dto';
import type { TransitionEventStatusDto } from './dto/transition-event-status.dto';
import type { UpdateEventDto } from './dto/update-event.dto';
import { addEventDays, countEventDays, MAX_OTHER_EVENT_DAYS, requiresEndDate, usesEndDate } from './event-type.util';
import { endOfDayInEventTimezone, notEndedEventWhere, startOfTodayInEventTimezone } from './event-calendar.util';
import { lockEvent } from './event-lock.util';
import {
  buildParticipatingEventFilter,
  EVENT_PARTICIPATING_CONGREGATIONS,
  extractParticipatingCongregationIds,
  userParticipatesInEvent,
} from './event-participation.util';
import type { EventResponse, EventWithDaysResponse } from './interfaces/event-response.interface';

const VALID_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['OPEN'],
  OPEN: ['CLOSED', 'CANCELLED'],
  // Reabrir (CLOSED -> OPEN) so antes do prazo: a regra esta em `transitionStatus`.
  CLOSED: ['OPEN', 'FINISHED'],
  FINISHED: [],
  CANCELLED: [],
};

const EDITABLE_FIELDS_BY_STATUS: Record<string, string[]> = {
  DRAFT: [
    'title',
    'ticketPrice',
    'registrationDeadline',
    'paymentDeadline',
    'venue',
    'address',
    'city',
    'state',
    'observations',
    'allCongregations',
    'congregationIds',
  ],
  OPEN: [
    'title',
    'ticketPrice',
    'registrationDeadline',
    'paymentDeadline',
    'venue',
    'address',
    'city',
    'state',
    'observations',
    'allCongregations',
    'congregationIds',
  ],
  CLOSED: ['observations'],
  FINISHED: [],
  CANCELLED: [],
};

const ROLE_RESTRICTED_FIELDS: Record<string, Record<string, string>> = {
  OPEN: {
    registrationDeadline: 'CIRCUIT_COORDINATOR',
    paymentDeadline: 'CIRCUIT_COORDINATOR',
  },
};

/** Nome do papel como o usuário o conhece: a mensagem de erro não expõe o identificador cru. */
const ROLE_LABELS: Record<string, string> = {
  CIRCUIT_COORDINATOR: 'o Coordenador do arranjo de ônibus no circuito',
};

/** Os dias do evento na ordem em que acontecem: detalhe, listagem e evento atual usam a mesma. */
const EVENT_CANCELLATION = {
  cancelledBy: { select: { id: true, name: true } },
  ...EVENT_PARTICIPATING_CONGREGATIONS,
} as const satisfies Prisma.EventInclude;
const EVENT_DAYS_IN_ORDER = {
  ...EVENT_CANCELLATION,
  eventDays: { orderBy: { dayNumber: 'asc' } },
} satisfies Prisma.EventInclude;

/** Ordem dos passos da regra do evento atual: o primeiro status com candidato vence. */
const CURRENT_EVENT_STATUS_PRIORITY: readonly EventStatus[] = [EventStatus.OPEN, EventStatus.CLOSED, EventStatus.DRAFT];

interface CurrentEventCandidate {
  status: EventStatus;
  createdAt: Date;
  updatedAt: Date;
  eventDays: Array<{ date: Date }>;
}

/** Evento sem dias vai para o fim da fila do seu passo. */
function firstDayTime(event: CurrentEventCandidate): number {
  if (event.eventDays.length === 0) {
    return Number.MAX_SAFE_INTEGER;
  }

  return Math.min(...event.eventDays.map((day) => day.date.getTime()));
}

/**
 * Ordena os candidatos pelos passos da regra: status na ordem de
 * `CURRENT_EVENT_STATUS_PRIORITY`; dentro de `OPEN` e `CLOSED`, o de primeiro dia
 * mais cedo; dentro de `DRAFT`, o atualizado por ultimo. O empate final pelo
 * criado por ultimo so existe para a resposta ser deterministica.
 */
function compareCurrentEventCandidates(a: CurrentEventCandidate, b: CurrentEventCandidate): number {
  const byStatus = CURRENT_EVENT_STATUS_PRIORITY.indexOf(a.status) - CURRENT_EVENT_STATUS_PRIORITY.indexOf(b.status);

  if (byStatus !== 0) {
    return byStatus;
  }

  const byStep =
    a.status === EventStatus.DRAFT ? b.updatedAt.getTime() - a.updatedAt.getTime() : firstDayTime(a) - firstDayTime(b);

  if (byStep !== 0) {
    return byStep;
  }

  return b.createdAt.getTime() - a.createdAt.getTime();
}

/**
 * Marcos das inscrições gravados junto com a troca manual de status: a publicação do
 * rascunho abre as inscrições, e `OPEN -> CLOSED` as encerra antes do prazo. Reabrir
 * (`CLOSED -> OPEN`) apaga o encerramento; a abertura continua a primeira. Quando o
 * ciclo de vida encerra no prazo, o marco é gravado por ele (`EventLifecycleService`).
 */
function registrationMilestones(from: EventStatus, to: EventStatus, now: Date): Prisma.EventUpdateInput {
  if (from === EventStatus.DRAFT && to === EventStatus.OPEN) {
    return { publishedAt: now };
  }

  if (from === EventStatus.OPEN && to === EventStatus.CLOSED) {
    return { registrationClosedAt: now };
  }

  if (from === EventStatus.CLOSED && to === EventStatus.OPEN) {
    return { registrationClosedAt: null };
  }

  return {};
}

interface EventRecord {
  id: string;
  title: string;
  type: string;
  ticketPrice: unknown;
  status: string;
  allCongregations?: boolean;
  participatingCongregations?: ReadonlyArray<{ congregationId: string }>;
  registrationDeadline: Date;
  paymentDeadline: Date;
  publishedAt: Date | null;
  registrationClosedAt: Date | null;
  cancelledAt: Date | null;
  cancelledBy: { id: string; name: string } | null;
  venue: string;
  address: string | null;
  city: string | null;
  state: string | null;
  observations: string | null;
  circuitId: string;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
}

interface EventDayCreateData {
  dayNumber: number;
  date: Date;
  label: string;
  departureTime: string;
  returnTime: string;
}

interface EventDayRecord {
  id: string;
  dayNumber: number;
  date: Date;
  label: string;
  departureTime: string;
  returnTime: string;
  status: string;
  eventId: string;
}

@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
  ) {}

  async create(circuitId: string, user: JwtPayload, dto: CreateEventDto): Promise<EventWithDaysResponse> {
    await this.ensureCircuitExists(circuitId);

    const days = dto.days ? this.buildExplicitDays(dto.type, dto.days) : this.generateDays(dto);
    const participation = await this.resolveParticipationForCreate(
      circuitId,
      dto.allCongregations,
      dto.congregationIds,
    );

    const event = await this.prisma.client.event.create({
      data: {
        title: dto.title,
        type: dto.type,
        ticketPrice: dto.ticketPrice,
        status: 'DRAFT',
        allCongregations: participation.allCongregations,
        registrationDeadline: endOfDayInEventTimezone(dto.registrationDeadline),
        paymentDeadline: endOfDayInEventTimezone(dto.paymentDeadline),
        venue: dto.venue,
        address: dto.address ?? null,
        city: dto.city ?? null,
        state: dto.state?.toUpperCase() ?? null,
        observations: dto.observations ?? null,
        circuitId,
        createdById: user.sub,
        eventDays: {
          create: days,
        },
        ...(participation.congregationIds.length > 0 && {
          participatingCongregations: {
            create: participation.congregationIds.map((congregationId) => ({ congregationId })),
          },
        }),
      },
      include: EVENT_DAYS_IN_ORDER,
    });

    this.logger.log(`Evento criado — id=${event.id}, title="${event.title}", circuitId=${circuitId}`);
    void this.auditLogService
      .log('CREATE', 'Event', event.id, user.sub, {
        oldValues: null,
        newValues: event as unknown as Record<string, unknown>,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: event.id }, 'Falha ao gravar audit log'));
    return this.toResponseWithDays(event);
  }

  /**
   * Copia apenas a configuração do evento e seus dias numa escrita aninhada atômica.
   * Datas antigas permanecem para edição; marcos e relações operacionais não são herdados.
   */
  async duplicate(id: string, user: JwtPayload): Promise<EventWithDaysResponse> {
    if (!isCircuitRole(user.role)) {
      throw new ForbiddenException('Apenas papéis do circuito podem duplicar eventos');
    }

    // O contrato de duplicação oculta a existência de eventos de outros circuitos com 404.
    const source = await this.prisma.client.event.findFirst({
      where: { id, circuitId: user.circuitId },
      include: EVENT_DAYS_IN_ORDER,
    });

    if (!source) {
      this.logger.warn(`Evento não encontrado para duplicação — id=${id}, circuitId=${user.circuitId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    const duplicatedDays = source.eventDays.map((day) => ({
      dayNumber: day.dayNumber,
      date: day.date,
      label: day.label,
      departureTime: day.departureTime,
      returnTime: day.returnTime,
      status: EventDayStatus.ACTIVE,
    }));

    const duplicatedParticipation = await this.resolveParticipationForDuplicate(source);

    const duplicated = await this.prisma.client.event.create({
      data: {
        title: source.title,
        type: source.type,
        ticketPrice: source.ticketPrice,
        status: EventStatus.DRAFT,
        allCongregations: duplicatedParticipation.allCongregations,
        registrationDeadline: source.registrationDeadline,
        paymentDeadline: source.paymentDeadline,
        venue: source.venue,
        address: source.address,
        city: source.city,
        state: source.state,
        observations: source.observations,
        circuitId: source.circuitId,
        createdById: user.sub,
        publishedAt: null,
        registrationClosedAt: null,
        cancelledAt: null,
        cancelledById: null,
        eventDays: { create: duplicatedDays },
        ...(duplicatedParticipation.congregationIds.length > 0 && {
          participatingCongregations: {
            create: duplicatedParticipation.congregationIds.map((congregationId) => ({ congregationId })),
          },
        }),
      },
      include: EVENT_DAYS_IN_ORDER,
    });

    this.logger.log(`Evento duplicado — sourceId=${source.id}, id=${duplicated.id}, circuitId=${source.circuitId}`);
    void this.auditLogService
      .log('CREATE', 'Event', duplicated.id, user.sub, {
        oldValues: null,
        newValues: { ...duplicated, duplicatedFromEventId: source.id } as unknown as Record<string, unknown>,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: duplicated.id }, 'Falha ao gravar audit log'));

    return this.toResponseWithDays(duplicated);
  }

  async findByCircuit(
    circuitId: string,
    page: number,
    limit: number,
    user: JwtPayload,
    status?: EventStatus,
  ): Promise<PaginatedResponse<EventWithDaysResponse>> {
    await this.ensureCircuitExists(circuitId);

    this.logger.debug(`Listando eventos — circuitId=${circuitId}, page=${page}, limit=${limit}, role=${user.role}`);

    const isRestricted = !isCircuitRole(user.role);
    // O filtro explícito não pode abrir uma exceção à privacidade dos rascunhos.
    if (isRestricted && status === EventStatus.DRAFT) {
      return { data: [], meta: { total: 0, page, limit, totalPages: 0 } };
    }

    const where: Prisma.EventWhereInput = {
      circuitId,
      ...(status ? { status } : isRestricted && { status: { not: EventStatus.DRAFT } }),
      ...buildParticipatingEventFilter(user),
    };

    const [data, total] = await Promise.all([
      this.prisma.client.event.findMany({
        where,
        include: EVENT_DAYS_IN_ORDER,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.client.event.count({ where }),
    ]);

    return {
      data: data.map((e) => this.toResponseWithDays(e)),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Evento atual do circuito, pela regra do evento padrao do painel:
   *
   * 1. `OPEN`, o de primeiro dia mais cedo;
   * 2. `CLOSED` que ainda nao terminou (mesma condicao do `EventLifecycleService`),
   *    o de primeiro dia mais cedo;
   * 3. `DRAFT` atualizado por ultimo, so para os papeis do circuito;
   * 4. nenhum: `null`.
   *
   * `FINISHED` e `CANCELLED` nunca sao o evento atual: so ficam selecionados por
   * escolha explicita do usuario, que o front guarda.
   *
   * @param now Momento de referencia (injetavel para testes).
   */
  async findCurrent(
    circuitId: string,
    user: JwtPayload,
    now: Date = new Date(),
  ): Promise<EventWithDaysResponse | null> {
    await this.ensureCircuitExists(circuitId);

    const todayStart = startOfTodayInEventTimezone(now);
    const canSeeDrafts = isCircuitRole(user.role);

    const participationFilter = buildParticipatingEventFilter(user);
    const statusOr: Prisma.EventWhereInput[] = [
      { status: EventStatus.OPEN },
      { status: EventStatus.CLOSED, ...notEndedEventWhere(todayStart) },
      ...(canSeeDrafts ? [{ status: EventStatus.DRAFT }] : []),
    ];
    const hasParticipationFilter = Object.keys(participationFilter).length > 0;

    const candidates = await this.prisma.client.event.findMany({
      where: hasParticipationFilter
        ? { circuitId, AND: [{ OR: statusOr }, participationFilter] }
        : { circuitId, OR: statusOr },
      include: EVENT_DAYS_IN_ORDER,
    });

    const [current] = [...candidates].sort(compareCurrentEventCandidates);

    this.logger.debug(
      `Evento atual — circuitId=${circuitId}, role=${user.role}, candidatos=${candidates.length}, ` +
        `eventId=${current?.id ?? 'nenhum'}`,
    );

    return current ? this.toResponseWithDays(current) : null;
  }

  async findOne(id: string, user: JwtPayload): Promise<EventWithDaysResponse> {
    const event = await this.prisma.client.event.findUnique({
      where: { id },
      include: EVENT_DAYS_IN_ORDER,
    });

    if (!event) {
      this.logger.warn(`Evento não encontrado — id=${id}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    if (!isCircuitRole(user.role) && event.status === EventStatus.DRAFT) {
      this.logger.warn(`Acesso negado: Evento em DRAFT — id=${id}, role=${user.role}`);
      throw new NotFoundException('Evento não encontrado');
    }

    if (!userParticipatesInEvent(event, user)) {
      this.logger.warn(`Acesso negado: Congregação não participa do evento — id=${id}, role=${user.role}`);
      throw new NotFoundException('Evento não encontrado');
    }

    return this.toResponseWithDays(event);
  }

  async update(id: string, dto: UpdateEventDto, user: JwtPayload): Promise<EventResponse> {
    const existing = await this.prisma.client.event.findUnique({ where: { id }, include: EVENT_CANCELLATION });

    if (!existing) {
      this.logger.warn(`Evento não encontrado — id=${id}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, existing.circuitId);

    const allowedFields = EDITABLE_FIELDS_BY_STATUS[existing.status] ?? [];
    const sentFields = Object.keys(dto).filter((key) => (dto as Record<string, unknown>)[key] !== undefined);
    const forbiddenFields = sentFields.filter((f) => !allowedFields.includes(f));

    if (forbiddenFields.length > 0) {
      throw new UnprocessableEntityException(
        fieldErrorBody(422, `Campos não editáveis no status ${existing.status}: ${forbiddenFields.join(', ')}`, {
          field: forbiddenFields[0],
          fields: forbiddenFields.map((field) => ({
            field,
            message: `Campo não editável no status ${existing.status}`,
          })),
          code: EVENT_ERROR_CODES.FIELD_NOT_EDITABLE,
        }),
      );
    }

    const restrictions = ROLE_RESTRICTED_FIELDS[existing.status];
    const restrictedFields = restrictions
      ? sentFields.filter((f) => restrictions[f] && restrictions[f] !== user.role)
      : [];

    if (restrictedFields.length > 0) {
      const requiredRole = restrictions![restrictedFields[0]!]!;

      throw new ForbiddenException(
        fieldErrorBody(
          403,
          `Apenas ${ROLE_LABELS[requiredRole] ?? requiredRole} pode editar: ${restrictedFields.join(', ')}`,
          {
            field: restrictedFields[0],
            fields: restrictedFields.map((field) => ({
              field,
              message: `Apenas ${ROLE_LABELS[requiredRole] ?? requiredRole} pode editar este campo`,
            })),
            code: EVENT_ERROR_CODES.FIELD_ROLE_RESTRICTED,
          },
        ),
      );
    }

    const isUpdatingParticipation = dto.allCongregations !== undefined || dto.congregationIds !== undefined;

    const updateData: Prisma.EventUpdateInput = {
      ...(dto.title !== undefined && { title: dto.title }),
      ...(dto.ticketPrice !== undefined && { ticketPrice: dto.ticketPrice }),
      ...(dto.registrationDeadline !== undefined && {
        registrationDeadline: endOfDayInEventTimezone(dto.registrationDeadline),
      }),
      ...(dto.paymentDeadline !== undefined && { paymentDeadline: endOfDayInEventTimezone(dto.paymentDeadline) }),
      ...(dto.venue !== undefined && { venue: dto.venue }),
      ...(dto.address !== undefined && { address: dto.address }),
      ...(dto.city !== undefined && { city: dto.city }),
      ...(dto.state !== undefined && { state: dto.state?.toUpperCase() ?? null }),
      ...(dto.observations !== undefined && { observations: dto.observations }),
    };

    const updated = isUpdatingParticipation
      ? await this.updateWithParticipation(id, existing.status, updateData, dto.allCongregations, dto.congregationIds)
      : await this.prisma.client.event.update({
          where: { id },
          data: updateData,
          include: EVENT_CANCELLATION,
        });

    this.logger.log(`Evento atualizado — id=${id}`);
    void this.auditLogService
      .log('UPDATE', 'Event', id, user.sub, {
        oldValues: existing as unknown as Record<string, unknown>,
        newValues: updated as unknown as Record<string, unknown>,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: id }, 'Falha ao gravar audit log'));
    return this.toResponse(updated);
  }

  async transitionStatus(id: string, dto: TransitionEventStatusDto, user: JwtPayload): Promise<EventResponse> {
    const existing = await this.prisma.client.event.findUnique({
      where: { id },
      include: { eventDays: true, ...EVENT_PARTICIPATING_CONGREGATIONS },
    });

    if (!existing) {
      this.logger.warn(`Evento não encontrado — id=${id}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, existing.circuitId);

    const validNext = VALID_TRANSITIONS[existing.status] ?? [];
    if (!validNext.includes(dto.status)) {
      throw new UnprocessableEntityException(`Transição inválida: ${existing.status} → ${dto.status}`);
    }

    const isOpeningEvent = existing.status === EventStatus.DRAFT && dto.status === EventStatus.OPEN;
    const hasNoActiveDays = isOpeningEvent && existing.eventDays.every((d) => d.status !== 'ACTIVE');

    if (hasNoActiveDays) {
      throw new UnprocessableEntityException('O evento deve ter pelo menos 1 dia ativo para ser aberto');
    }

    if (isOpeningEvent && existing.allCongregations === false) {
      await this.ensureHasActiveParticipant(existing);
    }

    // Reabrir depois do prazo não dura: o ciclo de vida encerraria de novo na hora seguinte, e o
    // prazo não pode ser alterado com as inscrições encerradas. Com o evento já terminado também
    // não: o prazo pode ter sido posto depois do evento, e o ciclo de vida o finalizaria.
    const now = new Date();
    const isReopening = existing.status === EventStatus.CLOSED && dto.status === EventStatus.OPEN;

    if (isReopening && existing.registrationDeadline < now) {
      throw new UnprocessableEntityException('O prazo de inscrição já passou: não é possível reabrir as inscrições');
    }

    if (isReopening && !(await this.hasNotEnded(id, now))) {
      throw new UnprocessableEntityException('O evento já terminou: não é possível reabrir as inscrições');
    }

    const updated = await this.updateWhileStatus(id, existing.status, {
      status: dto.status,
      ...registrationMilestones(existing.status, dto.status, now),
    });

    this.logger.log(`Status do evento alterado — id=${id}, ${existing.status} → ${dto.status}`);
    void this.auditLogService
      .log('UPDATE', 'Event', id, user.sub, {
        oldValues: { status: existing.status } as unknown as Record<string, unknown>,
        newValues: { status: updated.status } as unknown as Record<string, unknown>,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: id }, 'Falha ao gravar audit log'));
    return this.toResponse(updated);
  }

  private async hasNotEnded(id: string, now: Date): Promise<boolean> {
    const count = await this.prisma.client.event.count({
      where: { id, ...notEndedEventWhere(startOfTodayInEventTimezone(now)) },
    });

    return count > 0;
  }

  /**
   * Grava a troca só se o evento ainda está no status lido. Uma escrita incondicional
   * sobrescreveria outra troca feita no meio, como o ciclo de vida finalizando o evento, e o
   * evento voltaria a um status que já deixou.
   */
  private async updateWhileStatus(
    id: string,
    status: EventStatus,
    data: Prisma.EventUpdateInput,
  ): Promise<EventRecord> {
    try {
      return await this.prisma.client.event.update({ where: { id, status }, data, include: EVENT_CANCELLATION });
    } catch (err: unknown) {
      throw this.toStatusConflict(err);
    }
  }

  /** `P2025` numa escrita condicionada ao status quer dizer que ele mudou; outro erro segue como veio. */
  private toStatusConflict(err: unknown): unknown {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
      return new ConflictException('O status do evento mudou nesse meio-tempo. Confira o evento e tente de novo.');
    }

    return err;
  }

  async remove(id: string, user: JwtPayload): Promise<void> {
    const existing = await this.prisma.client.event.findUnique({ where: { id } });

    if (!existing) {
      this.logger.warn(`Evento não encontrado — id=${id}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, existing.circuitId);

    // O status é relido com o evento travado: publicado no meio, ele já pode ter inscrições.
    const removedBuses = await this.prisma.client.$transaction(async (tx) => {
      await lockEvent(tx, id);

      const current = await tx.event.findUnique({ where: { id }, select: { status: true } });

      if (!current) {
        throw new NotFoundException('Evento não encontrado');
      }

      if (current.status !== EventStatus.DRAFT) {
        throw new UnprocessableEntityException('Apenas eventos em rascunho podem ser removidos');
      }

      // Saem em cascata com o evento; a auditoria é o único lugar em que continuam registrados.
      const buses = await tx.bus.findMany({
        where: { eventDay: { eventId: id } },
        orderBy: [{ eventDay: { dayNumber: 'asc' } }, { number: 'asc' }],
      });

      await tx.event.delete({ where: { id } });

      return buses;
    });

    this.logger.warn(`Evento removido (hard-delete) — id=${id}`);
    void this.auditLogService
      .log('DELETE', 'Event', id, user.sub, {
        oldValues: { ...existing, buses: removedBuses },
        newValues: null,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: id }, 'Falha ao gravar audit log'));
  }

  async cancel(id: string, user: JwtPayload): Promise<EventResponse> {
    const event = await this.prisma.client.event.findUnique({ where: { id }, include: EVENT_CANCELLATION });

    if (!event) {
      this.logger.warn(`Evento não encontrado — id=${id}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    if (event.status === EventStatus.CANCELLED) {
      this.logger.debug(`Evento já cancelado (idempotente) — id=${id}`);
      return this.toResponse(event);
    }

    if (event.status !== EventStatus.OPEN) {
      throw new UnprocessableEntityException(
        `Apenas eventos em OPEN podem ser cancelados. Status atual: ${event.status}`,
      );
    }

    // O status no `where` faz a transação inteira falhar se outra troca aconteceu depois da leitura.
    const [updatedEvent] = await this.prisma.client
      .$transaction([
        this.prisma.client.event.update({
          where: { id, status: EventStatus.OPEN },
          data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: user.sub },
          include: EVENT_CANCELLATION,
        }),
        this.prisma.client.eventDay.updateMany({
          where: { eventId: id, status: 'ACTIVE' },
          data: { status: 'CANCELLED' },
        }),
        this.prisma.client.congregationEventStatus.updateMany({
          where: { eventId: id },
          data: { status: 'PENDING', finalizedById: null, finalizedAt: null },
        }),
        releaseSeats(this.prisma.client, { eventDay: { eventId: id } }),
      ])
      .catch((err: unknown) => {
        throw this.toStatusConflict(err);
      });

    this.logger.log(`Evento cancelado — id=${id}. Dias ativos, status de congregações resetados`);
    void this.auditLogService
      .log('UPDATE', 'Event', id, user.sub, {
        oldValues: { status: event.status } as unknown as Record<string, unknown>,
        newValues: { status: 'CANCELLED' } as unknown as Record<string, unknown>,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: id }, 'Falha ao gravar audit log'));
    return this.toResponse(updatedEvent);
  }

  /**
   * Dias do formato `days[]`: o `ASSEMBLY` tem exatamente 1, as datas não se repetem e a
   * numeração segue a ordem das datas, não a do payload.
   */
  private buildExplicitDays(type: EventType, input: CreateEventDayDto[]): EventDayCreateData[] {
    if (type === EventType.ASSEMBLY && input.length !== 1) {
      throw new UnprocessableEntityException(
        fieldErrorBody(422, 'Uma assembleia tem exatamente 1 dia', { field: 'days' }),
      );
    }

    if (new Set(input.map((day) => day.date)).size !== input.length) {
      throw new UnprocessableEntityException(
        fieldErrorBody(422, 'As datas dos dias do evento não podem se repetir', { field: 'days' }),
      );
    }

    return [...input]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((day, index) => {
        const date = new Date(`${day.date}T00:00:00Z`);

        return {
          dayNumber: index + 1,
          date,
          label: buildEventDayLabel(index + 1, date),
          departureTime: day.departureTime,
          returnTime: day.returnTime,
        };
      });
  }

  /** Formato legado: `date` a `endDate` (conforme o tipo), com os mesmos horários em todos os dias. */
  private generateDays(dto: CreateEventDto): EventDayCreateData[] {
    // O DTO só dispensa estes campos quando `days` vem; aqui `days` não veio.
    const { date: startIso, departureTime, returnTime } = dto;

    if (!startIso || !departureTime || !returnTime) {
      throw new UnprocessableEntityException(
        fieldErrorBody(422, 'Informe days ou date, departureTime e returnTime', { field: 'days' }),
      );
    }

    if (requiresEndDate(dto.type) && !dto.endDate) {
      throw new UnprocessableEntityException('endDate é obrigatório para congressos regionais');
    }

    if (
      usesEndDate(dto.type) &&
      dto.endDate &&
      new Date(`${dto.endDate}T00:00:00Z`) < new Date(`${startIso}T00:00:00Z`)
    ) {
      throw new UnprocessableEntityException('endDate deve ser maior ou igual a date');
    }

    const totalDays = countEventDays(dto.type, startIso, dto.endDate);

    if (dto.type === EventType.OTHER && totalDays > MAX_OTHER_EVENT_DAYS) {
      throw new UnprocessableEntityException(`Um evento do tipo Outro tem no máximo ${MAX_OTHER_EVENT_DAYS} dias`);
    }

    return Array.from({ length: totalDays }, (_, offset) => {
      const date = addEventDays(startIso, offset);

      return {
        dayNumber: offset + 1,
        date,
        label: buildEventDayLabel(offset + 1, date),
        departureTime,
        returnTime,
      };
    });
  }

  private toResponse(event: EventRecord): EventResponse {
    return {
      id: event.id,
      title: event.title,
      type: event.type,
      ticketPrice: String(event.ticketPrice),
      status: event.status,
      allCongregations: event.allCongregations ?? true,
      congregationIds: extractParticipatingCongregationIds(event),
      registrationDeadline: event.registrationDeadline,
      paymentDeadline: event.paymentDeadline,
      publishedAt: event.publishedAt,
      registrationClosedAt: event.registrationClosedAt,
      cancelledAt: event.cancelledAt,
      cancelledBy: event.cancelledBy ? { id: event.cancelledBy.id, name: event.cancelledBy.name } : null,
      venue: event.venue,
      address: event.address,
      city: event.city,
      state: event.state,
      observations: event.observations,
      circuitId: event.circuitId,
      createdById: event.createdById,
      createdAt: event.createdAt,
      updatedAt: event.updatedAt,
    };
  }

  /** Recebe os dias ja na ordem de `EVENT_DAYS_IN_ORDER`. */
  private toResponseWithDays(event: EventRecord & { eventDays: EventDayRecord[] }): EventWithDaysResponse {
    return {
      ...this.toResponse(event),
      days: event.eventDays.map((day) => this.toDayResponse(day)),
    };
  }

  private toDayResponse(day: EventDayRecord): EventDayResponse {
    return {
      id: day.id,
      dayNumber: day.dayNumber,
      date: day.date,
      label: day.label,
      departureTime: day.departureTime,
      returnTime: day.returnTime,
      status: day.status,
      eventId: day.eventId,
    };
  }

  private async resolveParticipationForCreate(
    circuitId: string,
    allCongregationsInput?: boolean,
    congregationIdsInput?: string[],
  ): Promise<{ allCongregations: boolean; congregationIds: string[] }> {
    const uniqueIds = congregationIdsInput ? [...new Set(congregationIdsInput)] : [];

    if (allCongregationsInput === true && uniqueIds.length > 0) {
      throw new UnprocessableEntityException(
        fieldErrorBody(422, 'Não informe congregationIds quando todas as congregações participam', {
          field: 'congregationIds',
          code: EVENT_ERROR_CODES.CONGREGATIONS_CONFLICT,
        }),
      );
    }

    const hasCongregationIds = congregationIdsInput !== undefined;
    const allCongregations = allCongregationsInput ?? !hasCongregationIds;

    if (allCongregations) {
      return { allCongregations: true, congregationIds: [] };
    }

    if (uniqueIds.length === 0) {
      throw new UnprocessableEntityException(
        fieldErrorBody(422, 'Selecione ao menos uma congregação participante', {
          field: 'congregationIds',
          code: EVENT_ERROR_CODES.CONGREGATIONS_REQUIRED,
        }),
      );
    }

    await this.ensureActiveCircuitCongregations(circuitId, uniqueIds);
    return { allCongregations: false, congregationIds: uniqueIds };
  }

  private async resolveParticipationForDuplicate(
    source: EventRecord,
  ): Promise<{ allCongregations: boolean; congregationIds: string[] }> {
    if (source.allCongregations !== false) {
      return { allCongregations: true, congregationIds: [] };
    }

    const sourceIds = extractParticipatingCongregationIds(source);
    if (sourceIds.length === 0) {
      return { allCongregations: true, congregationIds: [] };
    }

    const active = await this.prisma.client.congregation.findMany({
      where: { id: { in: sourceIds }, circuitId: source.circuitId, isActive: true },
      select: { id: true },
    });

    if (active.length === 0) {
      this.logger.warn(
        `Nenhuma congregação participante ativa ao duplicar evento — sourceId=${source.id}; usando todas as congregações`,
      );
      return { allCongregations: true, congregationIds: [] };
    }

    return { allCongregations: false, congregationIds: active.map((c) => c.id) };
  }

  private async ensureHasActiveParticipant(
    existing: Pick<EventRecord, 'circuitId' | 'allCongregations' | 'participatingCongregations'>,
  ): Promise<void> {
    const participantIds = extractParticipatingCongregationIds(existing);

    if (participantIds.length === 0) {
      throw new UnprocessableEntityException(
        fieldErrorBody(422, 'O evento deve ter pelo menos 1 congregação ativa participante para ser aberto', {
          field: 'congregationIds',
          code: EVENT_ERROR_CODES.CONGREGATIONS_REQUIRED,
        }),
      );
    }

    const activeCount = await this.prisma.client.congregation.count({
      where: { id: { in: participantIds }, circuitId: existing.circuitId, isActive: true },
    });

    if (activeCount === 0) {
      throw new UnprocessableEntityException(
        fieldErrorBody(422, 'O evento deve ter pelo menos 1 congregação ativa participante para ser aberto', {
          field: 'congregationIds',
          code: EVENT_ERROR_CODES.CONGREGATIONS_REQUIRED,
        }),
      );
    }
  }

  private async resolveParticipationForUpdate(
    tx: Prisma.TransactionClient,
    existing: EventRecord,
    allCongregationsInput?: boolean,
    congregationIdsInput?: string[],
  ): Promise<{ allCongregations: boolean; congregationIds: string[] }> {
    const uniqueInputIds = congregationIdsInput ? [...new Set(congregationIdsInput)] : undefined;

    if (allCongregationsInput === true && uniqueInputIds && uniqueInputIds.length > 0) {
      throw new UnprocessableEntityException(
        fieldErrorBody(422, 'Não informe congregationIds quando todas as congregações participam', {
          field: 'congregationIds',
          code: EVENT_ERROR_CODES.CONGREGATIONS_CONFLICT,
        }),
      );
    }

    const currentAll = existing.allCongregations ?? true;
    const nextAll = allCongregationsInput ?? (uniqueInputIds !== undefined ? false : currentAll);

    if (nextAll) {
      return { allCongregations: true, congregationIds: [] };
    }

    const targetIds = uniqueInputIds ?? extractParticipatingCongregationIds(existing);

    if (targetIds.length === 0) {
      throw new UnprocessableEntityException(
        fieldErrorBody(422, 'Selecione ao menos uma congregação participante', {
          field: 'congregationIds',
          code: EVENT_ERROR_CODES.CONGREGATIONS_REQUIRED,
        }),
      );
    }

    await this.ensureActiveCircuitCongregations(existing.circuitId, targetIds, tx);

    const enrolledOutside = await tx.eventPassenger.findMany({
      where: { eventId: existing.id, congregationId: { notIn: targetIds } },
      select: { congregationId: true },
      distinct: ['congregationId'],
    });

    if (enrolledOutside.length > 0) {
      throw new UnprocessableEntityException(
        fieldErrorBody(422, 'Não é possível remover congregações que já possuem passageiros inscritos neste evento', {
          field: 'congregationIds',
          code: EVENT_ERROR_CODES.CONGREGATION_HAS_ENROLLMENTS,
        }),
      );
    }

    return { allCongregations: false, congregationIds: targetIds };
  }

  /**
   * Trava a linha do evento (`FOR UPDATE`) antes de revalidar status, congregações ativas e
   * passageiros inscritos, evitando corrida com inscrições concorrentes ou fechamento do evento.
   */
  private async updateWithParticipation(
    eventId: string,
    expectedStatus: string,
    updateData: Prisma.EventUpdateInput,
    allCongregationsInput?: boolean,
    congregationIdsInput?: string[],
  ): Promise<EventRecord> {
    return this.prisma.client.$transaction(async (tx) => {
      await lockEvent(tx, eventId);

      const locked = await tx.event.findUnique({ where: { id: eventId }, include: EVENT_CANCELLATION });

      if (!locked) {
        throw new NotFoundException('Evento não encontrado');
      }

      if (locked.status !== expectedStatus) {
        throw new ConflictException('O status do evento mudou nesse meio-tempo. Confira o evento e tente de novo.');
      }

      const participation = await this.resolveParticipationForUpdate(
        tx,
        locked,
        allCongregationsInput,
        congregationIdsInput,
      );

      await tx.eventCongregation.deleteMany({ where: { eventId } });

      if (!participation.allCongregations) {
        await tx.eventCongregation.createMany({
          data: participation.congregationIds.map((congregationId) => ({ eventId, congregationId })),
        });
        await tx.congregationEventStatus.deleteMany({
          where: { eventId, congregationId: { notIn: participation.congregationIds } },
        });
      }

      return tx.event.update({
        where: { id: eventId },
        data: { ...updateData, allCongregations: participation.allCongregations },
        include: EVENT_CANCELLATION,
      });
    });
  }

  private async ensureActiveCircuitCongregations(
    circuitId: string,
    congregationIds: string[],
    client: Pick<Prisma.TransactionClient, 'congregation'> = this.prisma.client,
  ): Promise<void> {
    const found = await client.congregation.findMany({
      where: { id: { in: congregationIds }, circuitId, isActive: true },
      select: { id: true },
    });

    if (found.length !== congregationIds.length) {
      throw new UnprocessableEntityException(
        fieldErrorBody(422, 'Uma ou mais congregações não pertencem a este circuito ou estão inativas', {
          field: 'congregationIds',
          code: EVENT_ERROR_CODES.CONGREGATION_INVALID,
        }),
      );
    }
  }

  private async ensureCircuitExists(circuitId: string): Promise<void> {
    const circuit = await this.prisma.client.circuit.findUnique({
      where: { id: circuitId },
    });

    if (!circuit) {
      this.logger.warn(`Circuito não encontrado ao validar dependência — circuitId=${circuitId}`);
      throw new NotFoundException('Circuito não encontrado');
    }
  }
}
