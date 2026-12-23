import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { checkCircuitOwnership } from '../common/authorization/circuit-ownership.util';
import type { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import { EncryptionService } from '../common/encryption/encryption.service';
import type { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import { Prisma } from '../generated/prisma/client';
import { EventDayStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import type { BusPassengerItemResponse, BusPassengersResponse } from './interfaces/bus-passengers-response.interface';
import type {
  EventDayOccupancyResponse,
  EventOccupancyResponse,
} from './interfaces/event-occupancy-response.interface';
import type { PassengerWithoutSeatResponse } from './interfaces/passenger-without-seat-response.interface';

const BUS_SELECT = { id: true, number: true, label: true, capacity: true } satisfies Prisma.BusSelect;

const BUS_WITH_DAY_SELECT = {
  ...BUS_SELECT,
  eventDay: {
    select: {
      id: true,
      date: true,
      label: true,
      departureTime: true,
      returnTime: true,
      event: { select: { circuitId: true } },
    },
  },
} satisfies Prisma.BusSelect;

const OCCUPANCY_DAY_SELECT = {
  id: true,
  date: true,
  label: true,
  status: true,
  departureTime: true,
  returnTime: true,
  buses: { select: BUS_SELECT, orderBy: { number: 'asc' } },
} satisfies Prisma.EventDaySelect;

const BUS_PASSENGER_SELECT = {
  seatNumber: true,
  eventPassenger: {
    select: {
      id: true,
      paymentStatus: true,
      passenger: { select: { name: true, rgEncrypted: true } },
      congregation: { select: { id: true, name: true } },
      eventPassengerDays: { select: { eventDayId: true }, orderBy: { eventDay: { dayNumber: 'asc' } } },
    },
  },
} satisfies Prisma.EventPassengerDaySelect;

const PASSENGER_WITHOUT_SEAT_SELECT = {
  eventPassenger: {
    select: {
      id: true,
      createdAt: true,
      passenger: { select: { name: true } },
      congregation: { select: { id: true, name: true } },
    },
  },
} satisfies Prisma.EventPassengerDaySelect;

type OccupancyDay = Prisma.EventDayGetPayload<{ select: typeof OCCUPANCY_DAY_SELECT }>;
type BusPassengerRow = Prisma.EventPassengerDayGetPayload<{ select: typeof BUS_PASSENGER_SELECT }>;

interface PassengerSeat {
  eventDayId: string;
  busId: string | null;
  seatNumber: number | null;
}

function groupSeatsBy<K extends 'eventDayId' | 'busId'>(
  seats: PassengerSeat[],
  key: K,
): Map<PassengerSeat[K], PassengerSeat[]> {
  const groups = new Map<PassengerSeat[K], PassengerSeat[]>();

  for (const seat of seats) {
    const group = groups.get(seat[key]) ?? [];
    group.push(seat);
    groups.set(seat[key], group);
  }

  return groups;
}

@Injectable()
export class BusOccupancyService {
  private readonly logger = new Logger(BusOccupancyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
  ) {}

  /**
   * Ocupação de cada dia do evento e de cada ônibus do dia.
   *
   * Ônibus e poltronas são lidos do mesmo retrato do banco (`RepeatableRead`): um ônibus adicionado
   * entre as duas leituras apareceria só nas poltronas, e as contagens do dia não fechariam.
   */
  async getEventOccupancy(eventId: string, user: JwtPayload): Promise<EventOccupancyResponse> {
    const { eventDays, seats } = await this.prisma.client.$transaction(
      async (tx) => {
        const event = await tx.event.findUnique({
          where: { id: eventId },
          select: { circuitId: true, eventDays: { select: OCCUPANCY_DAY_SELECT, orderBy: { dayNumber: 'asc' } } },
        });

        if (!event) {
          this.logger.warn(`Evento não encontrado ao consultar a ocupação — eventId=${eventId}`);
          throw new NotFoundException('Evento não encontrado');
        }

        checkCircuitOwnership(user, event.circuitId);

        const passengerDays = await tx.eventPassengerDay.findMany({
          where: { eventDay: { eventId } },
          select: { eventDayId: true, busId: true, seatNumber: true },
        });

        return { eventDays: event.eventDays, seats: passengerDays };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );

    this.logger.debug(`Ocupação consultada — eventId=${eventId}, dias=${eventDays.length}`);

    const seatsByDay = groupSeatsBy(seats, 'eventDayId');

    return { days: eventDays.map((day) => this.toDayOccupancy(day, seatsByDay.get(day.id) ?? [])) };
  }

  /**
   * Passageiros de um ônibus, por poltrona.
   *
   * O Prisma busca cada relação num SQL à parte. Sem o retrato único (`RepeatableRead`), uma inscrição
   * removida entre dois deles viria com a poltrona e sem o passageiro, e a resposta seria 500.
   */
  async getBusPassengers(busId: string, user: JwtPayload): Promise<BusPassengersResponse> {
    const { bus, rows } = await this.prisma.client.$transaction(
      async (tx) => {
        const found = await tx.bus.findUnique({ where: { id: busId }, select: BUS_WITH_DAY_SELECT });

        if (!found) {
          this.logger.warn(`Ônibus não encontrado ao listar passageiros — busId=${busId}`);
          throw new NotFoundException('Ônibus não encontrado');
        }

        checkCircuitOwnership(user, found.eventDay.event.circuitId);

        const passengerDays = await tx.eventPassengerDay.findMany({
          where: { busId },
          select: BUS_PASSENGER_SELECT,
          orderBy: { seatNumber: 'asc' },
        });

        return { bus: found, rows: passengerDays };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    const { eventDay } = bus;

    this.logger.debug(`Passageiros do ônibus consultados — busId=${busId}, total=${rows.length}`);

    return {
      bus: { id: bus.id, number: bus.number, label: bus.label, capacity: bus.capacity },
      day: {
        eventDayId: eventDay.id,
        date: eventDay.date,
        label: eventDay.label,
        departureTime: eventDay.departureTime,
        returnTime: eventDay.returnTime,
      },
      passengers: rows.flatMap((row) => this.toBusPassenger(row)),
    };
  }

  /**
   * Quem viaja no dia e está sem poltrona, na ordem em que receberia uma vaga liberada. Dia cancelado
   * responde lista vazia: ninguém espera poltrona nele.
   */
  async getPassengersWithoutSeat(
    eventId: string,
    eventDayId: string,
    user: JwtPayload,
    query: PaginationQueryDto,
  ): Promise<PaginatedResponse<PassengerWithoutSeatResponse>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const { rows, total } = await this.prisma.client.$transaction(
      async (tx) => {
        await this.ensureDayAccess(tx, eventId, eventDayId, user);

        const where: Prisma.EventPassengerDayWhereInput = {
          eventDayId,
          busId: null,
          eventDay: { status: EventDayStatus.ACTIVE },
        };
        const passengerDays = await tx.eventPassengerDay.findMany({
          where,
          select: PASSENGER_WITHOUT_SEAT_SELECT,
          orderBy: [{ eventPassenger: { createdAt: 'asc' } }, { eventPassenger: { id: 'asc' } }],
          skip: (page - 1) * limit,
          take: limit,
        });

        return { rows: passengerDays, total: await tx.eventPassengerDay.count({ where }) };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );

    this.logger.debug(`Passageiros sem poltrona consultados — eventDayId=${eventDayId}, total=${total}`);

    return {
      data: rows.map(({ eventPassenger }) => ({
        eventPassengerId: eventPassenger.id,
        name: eventPassenger.passenger.name,
        congregation: { id: eventPassenger.congregation.id, name: eventPassenger.congregation.name },
        registeredAt: eventPassenger.createdAt,
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  private async ensureDayAccess(
    tx: Prisma.TransactionClient,
    eventId: string,
    eventDayId: string,
    user: JwtPayload,
  ): Promise<void> {
    const event = await tx.event.findUnique({ where: { id: eventId }, select: { circuitId: true } });

    if (!event) {
      this.logger.warn(`Evento não encontrado ao listar quem está sem poltrona — eventId=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    const day = await tx.eventDay.findFirst({ where: { id: eventDayId, eventId }, select: { id: true } });

    if (!day) {
      this.logger.warn(`Dia não encontrado no evento — eventId=${eventId}, eventDayId=${eventDayId}`);
      throw new NotFoundException('Dia do evento não encontrado');
    }
  }

  private toDayOccupancy(day: OccupancyDay, seats: PassengerSeat[]): EventDayOccupancyResponse {
    const seatsByBus = groupSeatsBy(seats, 'busId');
    const buses = day.buses.map((bus) => ({
      id: bus.id,
      number: bus.number,
      label: bus.label,
      capacity: bus.capacity,
      occupiedSeats: (seatsByBus.get(bus.id) ?? []).flatMap(({ seatNumber }) => seatNumber ?? []).sort((a, b) => a - b),
    }));
    const capacity = buses.reduce((total, bus) => total + bus.capacity, 0);
    const occupied = buses.reduce((total, bus) => total + bus.occupiedSeats.length, 0);

    return {
      eventDayId: day.id,
      date: day.date,
      label: day.label,
      status: day.status,
      departureTime: day.departureTime,
      returnTime: day.returnTime,
      passengers: seats.length,
      capacity,
      occupied,
      free: capacity - occupied,
      withoutSeat: seats.length - occupied,
      buses,
    };
  }

  /** O banco garante o número junto do ônibus (CHECK); a lista vazia só atende ao tipo opcional. */
  private toBusPassenger({ seatNumber, eventPassenger }: BusPassengerRow): BusPassengerItemResponse[] {
    if (seatNumber === null) {
      return [];
    }

    return [
      {
        eventPassengerId: eventPassenger.id,
        seatNumber,
        name: eventPassenger.passenger.name,
        rg: this.encryption.decrypt(eventPassenger.passenger.rgEncrypted),
        congregation: { id: eventPassenger.congregation.id, name: eventPassenger.congregation.name },
        paymentStatus: eventPassenger.paymentStatus,
        eventDayIds: eventPassenger.eventPassengerDays.map(({ eventDayId }) => eventDayId),
      },
    ];
  }
}
