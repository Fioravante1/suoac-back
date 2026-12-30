import type { PaginationMeta } from '../../common/interfaces/paginated-response.interface';
import type { PaymentStatus } from '../../generated/prisma/enums';

export interface SeatResponse {
  busId: string;
  busNumber: number;
  seatNumber: number;
}

export interface EventPassengerDayResponse {
  id: string;
  eventDayId: string;
  dayNumber: number;
  date: Date;
  label: string;
  checkedIn: boolean;
  checkedInAt: Date | null;
  /** Poltrona no dia, ou `null` quando não há ônibus ou vaga. */
  seat: SeatResponse | null;
}

export interface EventPassengerResponse {
  id: string;
  passenger: { id: string; name: string; rg: string; phone: string | null };
  totalAmount: string;
  paidAmount: string;
  paymentStatus: string;
  exemptionReason: string | null;
  observations: string | null;
  eventId: string;
  congregationId: string;
  /** Nome da congregação — presente apenas para roles de circuito. */
  congregationName?: string;
  registeredById: string;
  createdAt: Date;
  updatedAt: Date;
  days: EventPassengerDayResponse[];
}

export interface EventPassengerFinancialSummary {
  totalPassengers: number;
  totalExpected: string;
  totalReceived: string;
  totalPending: string;
  byStatus: { paid: number; partial: number; pending: number; exempt: number };
}

export interface EventPassengerStatusFacet {
  count: number;
  totalAmount: string;
  paidAmount: string;
  /** Valor em aberto; sempre `"0.00"` para isentos. */
  openAmount: string;
}

export interface EventPassengerDayFacet {
  eventDayId: string;
  dayNumber: number;
  label: string;
  going: number;
  notGoing: number;
}

export interface EventPassengerFacets {
  /** Respeita todos os filtros, menos `paymentStatus`. */
  byStatus: Record<PaymentStatus, EventPassengerStatusFacet>;
  /** Dias ativos do evento, por `dayNumber`. Respeita só o escopo e a busca. */
  byDay: EventPassengerDayFacet[];
  /** Inscritos sem poltrona em ao menos um dia ativo. Respeita o escopo, a busca e os dias. */
  withoutSeat: number;
}

export interface PaginatedPassengerResponse {
  data: EventPassengerResponse[];
  meta: PaginationMeta;
  financialSummary: EventPassengerFinancialSummary;
  facets: EventPassengerFacets;
}
