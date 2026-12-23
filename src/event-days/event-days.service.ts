import { ConflictException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { EVENT_ERROR_CODES, fieldErrorBody } from '../common/exceptions/field-error.util';
import { releaseSeats } from '../buses/seat-release.util';
import { checkCircuitOwnership, isCircuitRole } from '../common/authorization/circuit-ownership.util';
import {
  EVENT_PARTICIPATING_CONGREGATIONS,
  type EventParticipationShape,
  userParticipatesInEvent,
} from '../events/event-participation.util';
import { lockEvent } from '../events/event-lock.util';
import { Prisma } from '../generated/prisma/client';
import { EventDayStatus, EventStatus, EventType } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { MAX_EVENT_DAYS, type CreateEventDayDto } from './dto/create-event-day.dto';
import type { UpdateEventDayDto } from './dto/update-event-day.dto';
import { buildEventDayLabel } from './event-day-label.util';
import type { EventDayResponse } from './interfaces/event-day-response.interface';

const EDITABLE_EVENT_STATUSES = ['DRAFT', 'OPEN'];

/** Dia cujo número e rótulo mudaram na renumeração, para o audit log. */
interface RenumberedDay {
  id: string;
  from: { dayNumber: number; label: string };
  to: { dayNumber: number; label: string };
}

@Injectable()
export class EventDaysService {
  private readonly logger = new Logger(EventDaysService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
  ) {}

  async findByEvent(eventId: string, user: JwtPayload): Promise<EventDayResponse[]> {
    const event = await this.ensureEventExists(eventId, user);

    if (!isCircuitRole(user.role) && event.status === 'DRAFT') {
      this.logger.warn(`Acesso negado: Evento em DRAFT — eventId=${eventId}, role=${user.role}`);
      throw new NotFoundException('Evento não encontrado');
    }

    if (!userParticipatesInEvent(event, user)) {
      this.logger.warn(`Acesso negado: Congregação não participa do evento — eventId=${eventId}, role=${user.role}`);
      throw new NotFoundException('Evento não encontrado');
    }

    this.logger.debug(`Listando dias do evento — eventId=${eventId}`);

    const days = await this.prisma.client.eventDay.findMany({
      where: { eventId },
      orderBy: { dayNumber: 'asc' },
    });

    return days.map((d) => this.toResponse(d));
  }

  async findOne(id: string, user: JwtPayload): Promise<EventDayResponse> {
    const day = await this.prisma.client.eventDay.findUnique({
      where: { id },
      include: { event: { include: EVENT_PARTICIPATING_CONGREGATIONS } },
    });

    if (!day) {
      this.logger.warn(`Dia do evento não encontrado — id=${id}`);
      throw new NotFoundException('Dia do evento não encontrado');
    }

    checkCircuitOwnership(user, day.event.circuitId);

    if (!isCircuitRole(user.role) && day.event.status === 'DRAFT') {
      this.logger.warn(`Acesso negado: Evento em DRAFT — id=${id}, eventId=${day.eventId}, role=${user.role}`);
      throw new NotFoundException('Dia do evento não encontrado');
    }

    if (!userParticipatesInEvent(day.event, user)) {
      this.logger.warn(`Acesso negado: Congregação não participa do evento — id=${id}, eventId=${day.eventId}`);
      throw new NotFoundException('Dia do evento não encontrado');
    }

    return this.toResponse(day);
  }

  /**
   * Acrescenta um dia ao evento em `DRAFT` ou `OPEN`. A numeração (`dayNumber` e o rótulo) segue a
   * ordem das datas: um dia anterior aos que já existem renumera os seguintes.
   *
   * As regras que dependem do estado do evento são conferidas de novo dentro da transação, com a
   * linha do evento travada: outra requisição pode ter cancelado o evento ou ocupado a data entre
   * a primeira leitura e a escrita.
   */
  async create(eventId: string, dto: CreateEventDayDto, user: JwtPayload): Promise<EventDayResponse> {
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      select: { id: true, circuitId: true },
    });

    if (!event) {
      this.logger.warn(`Evento não encontrado ao acrescentar dia — eventId=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    const date = new Date(`${dto.date}T00:00:00Z`);

    const { created, renumbered } = await this.prisma.client
      .$transaction(async (tx) => {
        await lockEvent(tx, eventId);

        const locked = await tx.event.findUnique({ where: { id: eventId }, select: { status: true, type: true } });

        if (!locked) {
          throw new NotFoundException('Evento não encontrado');
        }

        if (!EDITABLE_EVENT_STATUSES.includes(locked.status)) {
          throw new UnprocessableEntityException(
            fieldErrorBody(422, `Não é possível adicionar dias a um evento com status ${locked.status}`, {
              code: EVENT_ERROR_CODES.STATUS_INVALID,
            }),
          );
        }

        const existingDays = await tx.eventDay.findMany({ where: { eventId }, select: { date: true, status: true } });

        if (existingDays.some((day) => day.date.getTime() === date.getTime())) {
          this.logger.warn(`Dia já existe na data — eventId=${eventId}, date=${dto.date}`);
          throw this.dateConflict();
        }

        if (existingDays.length >= MAX_EVENT_DAYS) {
          throw new UnprocessableEntityException(
            fieldErrorBody(422, `Um evento tem no máximo ${MAX_EVENT_DAYS} dias`, { field: 'days' }),
          );
        }

        const hasActiveDay = existingDays.some((day) => day.status === EventDayStatus.ACTIVE);

        if (locked.type === EventType.ASSEMBLY && hasActiveDay) {
          throw new UnprocessableEntityException(
            fieldErrorBody(422, 'Uma assembleia tem exatamente 1 dia', { field: 'days' }),
          );
        }

        const day = await tx.eventDay.create({
          data: {
            // Provisório: `renumberDays` põe o número final, pela ordem das datas. É 0 porque
            // nunca é número final (começam em 1) nem temporário da renumeração (negativos).
            dayNumber: 0,
            date,
            label: buildEventDayLabel(1, date),
            departureTime: dto.departureTime,
            returnTime: dto.returnTime,
            eventId,
          },
        });

        const changes = await this.renumberDays(tx, eventId);

        return { created: await tx.eventDay.findUniqueOrThrow({ where: { id: day.id } }), renumbered: changes };
      })
      .catch((err: unknown) => {
        // Duas requisições na mesma data só chegam ao unique do banco se o lock falhar; o campo
        // que o front usa para pintar o erro não pode depender disso.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw this.dateConflict();
        }

        throw err;
      });

    this.logger.log(`Dia do evento criado — id=${created.id}, eventId=${eventId}`);

    void this.auditLogService
      .log('CREATE', 'EventDay', created.id, user.sub, {
        oldValues: null,
        newValues: { ...created, renumberedDays: renumbered } as unknown as Record<string, unknown>,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: created.id }, 'Falha ao gravar audit log'));

    return this.toResponse(created);
  }

  async update(id: string, dto: UpdateEventDayDto, user: JwtPayload): Promise<EventDayResponse> {
    const day = await this.prisma.client.eventDay.findUnique({
      where: { id },
      include: { event: true },
    });

    if (!day) {
      this.logger.warn(`Dia do evento não encontrado — id=${id}`);
      throw new NotFoundException('Dia do evento não encontrado');
    }

    checkCircuitOwnership(user, day.event.circuitId);

    if (!EDITABLE_EVENT_STATUSES.includes(day.event.status)) {
      throw new UnprocessableEntityException(`Não é possível editar dias de um evento com status ${day.event.status}`);
    }

    if (day.status === 'CANCELLED') {
      throw new UnprocessableEntityException('Não é possível editar um dia cancelado');
    }

    const updated = await this.prisma.client.eventDay.update({
      where: { id },
      data: {
        ...(dto.departureTime !== undefined && { departureTime: dto.departureTime }),
        ...(dto.returnTime !== undefined && { returnTime: dto.returnTime }),
      },
    });

    this.logger.log(`Dia do evento atualizado — id=${id}, eventId=${day.eventId}`);

    void this.auditLogService
      .log('UPDATE', 'EventDay', id, user.sub, {
        oldValues: day as unknown as Record<string, unknown>,
        newValues: updated as unknown as Record<string, unknown>,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: id }, 'Falha ao gravar audit log'));

    return this.toResponse(updated);
  }

  /**
   * Cancela um dia; cancelar o último dia ativo cancela o evento junto.
   *
   * O estado e a contagem de dias ativos são lidos com o evento travado: dois cancelamentos em
   * paralelo deixariam o evento ativo sem nenhum dia ativo, e um ônibus poderia ser cadastrado num
   * dia que acabou de ser cancelado.
   */
  async cancel(id: string, user: JwtPayload): Promise<EventDayResponse> {
    const day = await this.prisma.client.eventDay.findUnique({
      where: { id },
      include: { event: true },
    });

    if (!day) {
      this.logger.warn(`Dia do evento não encontrado — id=${id}`);
      throw new NotFoundException('Dia do evento não encontrado');
    }

    checkCircuitOwnership(user, day.event.circuitId);

    const { result, previousStatus, cancelledEventStatus } = await this.prisma.client.$transaction(async (tx) => {
      await lockEvent(tx, day.eventId);

      const current = await tx.eventDay.findUnique({ where: { id }, include: { event: true } });

      if (!current) {
        throw new NotFoundException('Dia do evento não encontrado');
      }

      if (!EDITABLE_EVENT_STATUSES.includes(current.event.status)) {
        throw new UnprocessableEntityException(
          `Não é possível cancelar dias de um evento com status ${current.event.status}`,
        );
      }

      if (current.status === EventDayStatus.CANCELLED) {
        return { result: current, previousStatus: current.status, cancelledEventStatus: null };
      }

      const activeDaysCount = await tx.eventDay.count({
        where: { eventId: day.eventId, status: EventDayStatus.ACTIVE },
      });
      const updated = await tx.eventDay.update({ where: { id }, data: { status: EventDayStatus.CANCELLED } });
      await releaseSeats(tx, { eventDayId: id });

      if (activeDaysCount > 1) {
        return { result: updated, previousStatus: current.status, cancelledEventStatus: null };
      }

      await tx.event.update({
        where: { id: day.eventId },
        data: { status: EventStatus.CANCELLED, cancelledAt: new Date(), cancelledById: user.sub },
      });
      await tx.congregationEventStatus.updateMany({
        where: { eventId: day.eventId },
        data: { status: 'PENDING', finalizedById: null, finalizedAt: null },
      });

      return { result: updated, previousStatus: current.status, cancelledEventStatus: current.event.status };
    });

    if (previousStatus === EventDayStatus.CANCELLED) {
      this.logger.debug(`Dia do evento já cancelado (idempotente) — id=${id}`);
      return this.toResponse(result);
    }

    this.logger.log(`Dia do evento cancelado — id=${id}, eventId=${day.eventId}`);

    if (cancelledEventStatus) {
      this.logger.log(
        `Último dia ativo cancelado — eventId=${day.eventId}. Evento transicionado para CANCELLED, status de congregações resetados`,
      );
      void this.auditLogService
        .log('UPDATE', 'Event', day.eventId, user.sub, {
          oldValues: { status: cancelledEventStatus },
          newValues: { status: EventStatus.CANCELLED },
        })
        .catch((err: unknown) => this.logger.error({ err, entityId: day.eventId }, 'Falha ao gravar audit log'));
    }

    void this.auditLogService
      .log('UPDATE', 'EventDay', id, user.sub, {
        oldValues: { status: previousStatus },
        newValues: { status: EventDayStatus.CANCELLED },
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: id }, 'Falha ao gravar audit log'));

    return this.toResponse(result);
  }

  /** Remove um dia, só em evento `DRAFT` e nunca o último do evento. */
  async remove(id: string, user: JwtPayload): Promise<void> {
    const day = await this.prisma.client.eventDay.findUnique({
      where: { id },
      include: { event: true },
    });

    if (!day) {
      this.logger.warn(`Dia do evento não encontrado — id=${id}`);
      throw new NotFoundException('Dia do evento não encontrado');
    }

    checkCircuitOwnership(user, day.event.circuitId);

    // Status e contagem são lidos de novo com o evento travado: dois DELETE em paralelo, ou um
    // cancelamento no meio, não podem deixar o evento sem dia nem apagar dia de evento já aberto.
    const { renumbered, removedBuses } = await this.prisma.client.$transaction(async (tx) => {
      await lockEvent(tx, day.eventId);

      const locked = await tx.event.findUnique({ where: { id: day.eventId }, select: { status: true } });
      const current = await tx.eventDay.findUnique({ where: { id }, select: { id: true } });

      if (!locked || !current) {
        throw new NotFoundException('Dia do evento não encontrado');
      }

      if (locked.status !== EventStatus.DRAFT) {
        throw new UnprocessableEntityException(
          fieldErrorBody(422, `Só é possível remover dias de um evento em rascunho. Status atual: ${locked.status}`, {
            code: EVENT_ERROR_CODES.STATUS_INVALID,
          }),
        );
      }

      const daysCount = await tx.eventDay.count({ where: { eventId: day.eventId } });

      if (daysCount <= 1) {
        throw new UnprocessableEntityException(
          fieldErrorBody(422, 'Não é possível remover o último dia do evento', { field: 'days' }),
        );
      }

      // Saem em cascata com o dia; a auditoria é o único lugar em que continuam registrados.
      const buses = await tx.bus.findMany({ where: { eventDayId: id }, orderBy: { number: 'asc' } });

      await tx.eventDay.delete({ where: { id } });

      return { renumbered: await this.renumberDays(tx, day.eventId), removedBuses: buses };
    });

    this.logger.warn(`Dia do evento removido (hard-delete) — id=${id}, eventId=${day.eventId}`);

    void this.auditLogService
      .log('DELETE', 'EventDay', id, user.sub, {
        oldValues: { ...day, buses: removedBuses },
        newValues: { renumberedDays: renumbered },
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: id }, 'Falha ao gravar audit log'));
  }

  private dateConflict(): ConflictException {
    return new ConflictException({
      statusCode: 409,
      message: 'O evento já tem um dia nessa data',
      error: 'Conflict',
      field: 'date',
    });
  }

  /**
   * Põe `dayNumber` e o rótulo na ordem das datas (1, 2, 3...), mexendo só nos dias que mudam, e
   * devolve o que mudou (para a auditoria). `(eventId, dayNumber)` é único: os dias que mudam
   * passam antes por um número negativo, para que dois deles nunca disputem o mesmo número no
   * meio da renumeração.
   */
  private async renumberDays(tx: Prisma.TransactionClient, eventId: string): Promise<RenumberedDay[]> {
    const days = await tx.eventDay.findMany({ where: { eventId }, orderBy: { date: 'asc' } });
    const changes = days
      .map((day, index) => ({ day, dayNumber: index + 1, label: buildEventDayLabel(index + 1, day.date) }))
      .filter(({ day, dayNumber, label }) => day.dayNumber !== dayNumber || day.label !== label);

    for (const { day, dayNumber } of changes) {
      await tx.eventDay.update({ where: { id: day.id }, data: { dayNumber: -dayNumber } });
    }

    for (const { day, dayNumber, label } of changes) {
      await tx.eventDay.update({ where: { id: day.id }, data: { dayNumber, label } });
    }

    return changes.map(({ day, dayNumber, label }) => ({
      id: day.id,
      from: { dayNumber: day.dayNumber, label: day.label },
      to: { dayNumber, label },
    }));
  }

  private toResponse(day: {
    id: string;
    dayNumber: number;
    date: Date;
    label: string;
    departureTime: string;
    returnTime: string;
    status: string;
    eventId: string;
  }): EventDayResponse {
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

  private async ensureEventExists(
    eventId: string,
    user: JwtPayload,
  ): Promise<{ id: string; status: string; circuitId: string } & EventParticipationShape> {
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      select: { id: true, status: true, circuitId: true, allCongregations: true, ...EVENT_PARTICIPATING_CONGREGATIONS },
    });

    if (!event) {
      this.logger.warn(`Evento não encontrado ao validar dependência — eventId=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    return event;
  }
}
