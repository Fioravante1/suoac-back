import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { checkCircuitOwnership } from '../common/authorization/circuit-ownership.util';
import { EVENT_ERROR_CODES, fieldErrorBody } from '../common/exceptions/field-error.util';
import { lockEventPassenger } from '../event-passengers/event-passenger-lock.util';
import { lockEventShared } from '../events/event-lock.util';
import { Prisma } from '../generated/prisma/client';
import { EventDayStatus, EventStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import type { MoveSeatDto } from './dto/move-seat.dto';
import type { MoveSeatResponse } from './interfaces/move-seat-response.interface';
import { SeatAllocationService } from './seat-allocation.service';

/** Encerrar as inscrições não impede reorganizar os ônibus. */
const SEAT_CHANGE_STATUSES: EventStatus[] = [EventStatus.OPEN, EventStatus.CLOSED];

const PASSENGER_DAY_SELECT = {
  id: true,
  busId: true,
  seatNumber: true,
  eventDay: { select: { status: true, event: { select: { status: true } } } },
} satisfies Prisma.EventPassengerDaySelect;

interface TargetBus {
  id: string;
  number: number;
}

/** Troca de poltrona pedida por uma pessoa. A entrega automática fica no `SeatAllocationService`. */
@Injectable()
export class SeatReassignmentService {
  private readonly logger = new Logger(SeatReassignmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
    private readonly seatAllocationService: SeatAllocationService,
  ) {}

  /**
   * Leva o passageiro para uma poltrona livre do mesmo dia, no mesmo ônibus ou em outro. Também atende
   * quem está sem poltrona. Pedir a poltrona atual não muda nada nem grava auditoria.
   *
   * A poltrona deixada fica livre: se havia uma vaga para onde ir, ninguém dependia desta.
   */
  async moveSeat(
    eventPassengerId: string,
    eventDayId: string,
    dto: MoveSeatDto,
    user: JwtPayload,
  ): Promise<MoveSeatResponse> {
    const enrollment = await this.prisma.client.eventPassenger.findUnique({
      where: { id: eventPassengerId },
      select: { eventId: true, event: { select: { circuitId: true } } },
    });

    if (!enrollment) {
      this.logger.warn(`Inscrição não encontrada ao trocar poltrona — id=${eventPassengerId}`);
      throw new NotFoundException('Inscrição não encontrada');
    }

    checkCircuitOwnership(user, enrollment.event.circuitId);

    const bus = await this.prisma.client
      .$transaction(async (tx) => {
        await lockEventShared(tx, enrollment.eventId);
        await lockEventPassenger(tx, eventPassengerId);
        await this.seatAllocationService.lockDays(tx, [eventDayId]);

        return this.reassign(tx, eventPassengerId, eventDayId, dto, user.sub);
      })
      .catch((err: unknown) => {
        // A trava do dia já evita a disputa; o índice único é a garantia final.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw this.seatTaken(dto);
        }

        throw err;
      });

    return { eventPassengerId, eventDayId, busId: bus.id, busNumber: bus.number, seatNumber: dto.seatNumber };
  }

  private async reassign(
    tx: Prisma.TransactionClient,
    eventPassengerId: string,
    eventDayId: string,
    dto: MoveSeatDto,
    userId: string,
  ): Promise<TargetBus> {
    const current = await tx.eventPassengerDay.findUnique({
      where: { eventPassengerId_eventDayId: { eventPassengerId, eventDayId } },
      select: PASSENGER_DAY_SELECT,
    });

    if (!current) {
      this.logger.warn(`Dia não encontrado na inscrição — id=${eventPassengerId}, eventDayId=${eventDayId}`);
      throw new NotFoundException('Dia não encontrado na inscrição');
    }

    this.ensureDayAcceptsChange(current.eventDay.event.status, current.eventDay.status, eventDayId);

    const bus = await this.loadTargetBus(tx, eventDayId, dto);

    if (current.busId === dto.busId && current.seatNumber === dto.seatNumber) {
      return bus;
    }

    const occupant = await tx.eventPassengerDay.findUnique({
      where: { busId_seatNumber: { busId: dto.busId, seatNumber: dto.seatNumber } },
      select: { id: true },
    });

    if (occupant) {
      throw this.seatTaken(dto);
    }

    await tx.eventPassengerDay.update({
      where: { id: current.id },
      data: { busId: dto.busId, seatNumber: dto.seatNumber },
    });
    await tx.auditLog.create({
      data: this.auditLogService.buildCreateData('UPDATE', 'EventPassengerDay', current.id, userId, {
        oldValues: { busId: current.busId, seatNumber: current.seatNumber },
        newValues: { eventPassengerId, eventDayId, busId: dto.busId, seatNumber: dto.seatNumber },
      }),
    });

    this.logger.log(`Poltrona trocada — id=${eventPassengerId}, eventDayId=${eventDayId}, busId=${dto.busId}`);

    return bus;
  }

  private ensureDayAcceptsChange(eventStatus: EventStatus, dayStatus: EventDayStatus, eventDayId: string): void {
    if (!SEAT_CHANGE_STATUSES.includes(eventStatus)) {
      this.logger.warn(`Troca de poltrona recusada — eventDayId=${eventDayId}, status=${eventStatus}`);
      throw new ConflictException(
        fieldErrorBody(409, 'Só é possível trocar a poltrona em um evento aberto ou com inscrições encerradas', {
          code: EVENT_ERROR_CODES.STATUS_INVALID,
        }),
      );
    }

    if (dayStatus === EventDayStatus.CANCELLED) {
      this.logger.warn(`Troca de poltrona recusada: dia cancelado — eventDayId=${eventDayId}`);
      throw new ConflictException(
        fieldErrorBody(409, 'Não é possível trocar a poltrona em um dia cancelado', {
          code: EVENT_ERROR_CODES.DAY_CANCELLED,
        }),
      );
    }
  }

  private async loadTargetBus(
    tx: Prisma.TransactionClient,
    eventDayId: string,
    { busId, seatNumber }: MoveSeatDto,
  ): Promise<TargetBus> {
    const bus = await tx.bus.findUnique({
      where: { id: busId },
      select: { id: true, number: true, capacity: true, eventDayId: true },
    });

    if (!bus) {
      this.logger.warn(`Ônibus não encontrado ao trocar poltrona — busId=${busId}`);
      throw new NotFoundException('Ônibus não encontrado');
    }

    if (bus.eventDayId !== eventDayId) {
      throw new BadRequestException(fieldErrorBody(400, 'O ônibus não é deste dia', { field: 'busId' }));
    }

    if (seatNumber > bus.capacity) {
      throw new BadRequestException(
        fieldErrorBody(400, `Este ônibus tem ${bus.capacity} poltronas`, { field: 'seatNumber' }),
      );
    }

    return { id: bus.id, number: bus.number };
  }

  private seatTaken({ busId, seatNumber }: MoveSeatDto): ConflictException {
    this.logger.warn(`Poltrona já ocupada — busId=${busId}, seatNumber=${seatNumber}`);

    return new ConflictException(
      fieldErrorBody(409, 'Esta poltrona já está ocupada', { code: EVENT_ERROR_CODES.SEAT_TAKEN }),
    );
  }
}
