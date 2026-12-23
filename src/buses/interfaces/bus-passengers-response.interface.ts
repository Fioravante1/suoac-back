import type { PaymentStatus } from '../../generated/prisma/enums';

export interface BusPassengerItemResponse {
  eventPassengerId: string;
  seatNumber: number;
  name: string;
  rg: string;
  congregation: { id: string; name: string };
  paymentStatus: PaymentStatus;
  /** Todos os dias da inscrição, na ordem do evento, e não só o dia deste ônibus. */
  eventDayIds: string[];
}

export interface BusPassengersResponse {
  bus: { id: string; number: number; label: string | null; capacity: number };
  day: { eventDayId: string; date: Date; label: string; departureTime: string; returnTime: string };
  passengers: BusPassengerItemResponse[];
}
