import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { checkCircuitOwnership } from '../common/authorization/circuit-ownership.util';
import { EVENT_ERROR_CODES, fieldErrorBody } from '../common/exceptions/field-error.util';
import { lockEvent } from '../events/event-lock.util';
import type { Prisma } from '../generated/prisma/client';
import { EventDayStatus, EventStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { DEFAULT_BUS_CAPACITY } from './buses.constants';
import type { CreateBusesDto } from './dto/create-buses.dto';
import type { BusResponse } from './interfaces/bus-response.interface';
import { SeatAllocationService } from './seat-allocation.service';

const CLOSED_TO_BUSES_STATUSES: EventStatus[] = [EventStatus.FINISHED, EventStatus.CANCELLED];

@Injectable()
export class BusesService {
  private readonly logger = new Logger(BusesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
    private readonly seatAllocationService: SeatAllocationService,
  ) {}

  /**
   * Cadastra `quantity` ônibus em cada dia informado: ou todos, ou nenhum.
   *
   * A numeração continua do último ônibus de cada dia. O estado do evento, o dos dias e o último
   * número são lidos com o evento travado, para que dois envios simultâneos não repitam número nem
   * um cancelamento no meio deixe ônibus em dia cancelado.
   *
   * Quem já estava inscrito e sem poltrona nesses dias recebe uma, agrupado por congregação.
   */
  async create(eventId: string, dto: CreateBusesDto, user: JwtPayload): Promise<BusResponse[]> {
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      select: { id: true, circuitId: true },
    });

    if (!event) {
      this.logger.warn(`Evento não encontrado ao cadastrar ônibus — eventId=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    const buses = await this.prisma.client.$transaction(async (tx) => {
      await lockEvent(tx, eventId);
      await this.ensureEventAcceptsBuses(tx, eventId);

      const dayIds = await this.loadActiveDayIds(tx, eventId, dto.eventDayIds);
      const lastNumbers = await this.loadLastNumbers(tx, dayIds);

      const created = await tx.bus.createManyAndReturn({
        data: dayIds.flatMap((eventDayId) =>
          Array.from({ length: dto.quantity }, (_, index) => ({
            eventDayId,
            number: (lastNumbers.get(eventDayId) ?? 0) + index + 1,
            capacity: DEFAULT_BUS_CAPACITY,
            label: dto.label ?? null,
          })),
        ),
      });
      const responses = created.map((bus) => this.toResponse(bus));

      await tx.auditLog.createMany({
        data: responses.map((bus) =>
          this.auditLogService.buildCreateData('CREATE', 'Bus', bus.id, user.sub, {
            oldValues: null,
            newValues: { ...bus, eventId: event.id },
          }),
        ),
      });

      await this.seatAllocationService.fillFreeSeats(tx, dayIds, 'CONGREGATION', user.sub);

      // O banco não garante a ordem do RETURNING; a do contrato é dia do evento e número.
      return responses.sort(
        (a, b) => dayIds.indexOf(a.eventDayId) - dayIds.indexOf(b.eventDayId) || a.number - b.number,
      );
    });

    this.logger.log(`Ônibus cadastrados — eventId=${eventId}, total=${buses.length}`);

    return buses;
  }

  private async ensureEventAcceptsBuses(tx: Prisma.TransactionClient, eventId: string): Promise<void> {
    const event = await tx.event.findUnique({ where: { id: eventId }, select: { status: true } });

    if (!event) {
      throw new NotFoundException('Evento não encontrado');
    }

    if (CLOSED_TO_BUSES_STATUSES.includes(event.status)) {
      this.logger.warn(`Cadastro de ônibus recusado — eventId=${eventId}, status=${event.status}`);
      throw new ConflictException(
        fieldErrorBody(409, 'Não é possível cadastrar ônibus em um evento finalizado ou cancelado', {
          code: EVENT_ERROR_CODES.STATUS_INVALID,
        }),
      );
    }
  }

  /** Ids dos dias pedidos, na ordem dos dias do evento. */
  private async loadActiveDayIds(
    tx: Prisma.TransactionClient,
    eventId: string,
    eventDayIds: string[],
  ): Promise<string[]> {
    const days = await tx.eventDay.findMany({
      where: { id: { in: eventDayIds }, eventId },
      select: { id: true, status: true },
      orderBy: { dayNumber: 'asc' },
    });

    if (days.length !== eventDayIds.length) {
      throw new BadRequestException(
        fieldErrorBody(400, 'Um ou mais dias não pertencem a este evento', { field: 'eventDayIds' }),
      );
    }

    if (days.some((day) => day.status === EventDayStatus.CANCELLED)) {
      this.logger.warn(`Cadastro de ônibus recusado: dia cancelado — eventId=${eventId}`);
      throw new ConflictException(
        fieldErrorBody(409, 'Não é possível cadastrar ônibus em um dia cancelado', {
          code: EVENT_ERROR_CODES.DAY_CANCELLED,
        }),
      );
    }

    return days.map((day) => day.id);
  }

  /** Maior número de ônibus de cada dia; dia sem ônibus fica fora do mapa. */
  private async loadLastNumbers(tx: Prisma.TransactionClient, dayIds: string[]): Promise<Map<string, number>> {
    const rows = await tx.bus.groupBy({
      by: ['eventDayId'],
      where: { eventDayId: { in: dayIds } },
      _max: { number: true },
    });

    return new Map(rows.map((row) => [row.eventDayId, row._max.number ?? 0]));
  }

  private toResponse(bus: BusResponse): BusResponse {
    return {
      id: bus.id,
      eventDayId: bus.eventDayId,
      number: bus.number,
      capacity: bus.capacity,
      label: bus.label,
    };
  }
}
