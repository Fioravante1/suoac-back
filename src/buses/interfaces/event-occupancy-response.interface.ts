import type { EventDayStatus } from '../../generated/prisma/enums';

export interface BusOccupancyResponse {
  id: string;
  number: number;
  label: string | null;
  capacity: number;
  /** Números das poltronas ocupadas, em ordem crescente. */
  occupiedSeats: number[];
}

export interface EventDayOccupancyResponse {
  eventDayId: string;
  date: Date;
  label: string;
  status: EventDayStatus;
  departureTime: string;
  returnTime: string;
  passengers: number;
  capacity: number;
  occupied: number;
  free: number;
  withoutSeat: number;
  buses: BusOccupancyResponse[];
}

export interface EventOccupancyResponse {
  days: EventDayOccupancyResponse[];
}
