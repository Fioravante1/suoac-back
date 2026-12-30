import { ApiProperty } from '@nestjs/swagger';
import { PaginationMeta } from '../../common/interfaces/paginated-response.interface';
import { PaymentStatus } from '../../generated/prisma/enums';

export class SeatResponse {
  busId!: string;
  busNumber!: number;
  seatNumber!: number;
}

export class EventPassengerDayResponse {
  id!: string;
  eventDayId!: string;
  dayNumber!: number;
  date!: Date;
  label!: string;
  checkedIn!: boolean;
  checkedInAt!: Date | null;
  /** Poltrona no dia, ou `null` quando não há ônibus ou vaga. */
  seat!: SeatResponse | null;
}

export class EnrolledPassengerResponse {
  id!: string;
  name!: string;
  rg!: string;
  phone!: string | null;
}

export class EventPassengerResponse {
  id!: string;
  passenger!: EnrolledPassengerResponse;
  totalAmount!: string;
  paidAmount!: string;
  @ApiProperty({ enum: PaymentStatus, enumName: 'PaymentStatus' })
  paymentStatus!: string;
  exemptionReason!: string | null;
  observations!: string | null;
  eventId!: string;
  congregationId!: string;
  /** Nome da congregação — presente apenas para roles de circuito. */
  congregationName?: string;
  registeredById!: string;
  createdAt!: Date;
  updatedAt!: Date;
  days!: EventPassengerDayResponse[];
}

export class EventPassengerStatusCounts {
  paid!: number;
  partial!: number;
  pending!: number;
  exempt!: number;
}

export class EventPassengerFinancialSummary {
  totalPassengers!: number;
  totalExpected!: string;
  totalReceived!: string;
  totalPending!: string;
  byStatus!: EventPassengerStatusCounts;
}

export class EventPassengerStatusFacet {
  count!: number;
  totalAmount!: string;
  paidAmount!: string;
  /** Valor em aberto; sempre `"0.00"` para isentos. */
  openAmount!: string;
}

export class EventPassengerStatusFacets implements Record<PaymentStatus, EventPassengerStatusFacet> {
  PENDING!: EventPassengerStatusFacet;
  PARTIAL!: EventPassengerStatusFacet;
  PAID!: EventPassengerStatusFacet;
  EXEMPT!: EventPassengerStatusFacet;
}

export class EventPassengerDayFacet {
  eventDayId!: string;
  dayNumber!: number;
  label!: string;
  going!: number;
  notGoing!: number;
}

export class EventPassengerFacets {
  /** Respeita todos os filtros, menos `paymentStatus`. */
  byStatus!: EventPassengerStatusFacets;
  /** Dias ativos do evento, por `dayNumber`. Respeita só o escopo e a busca. */
  byDay!: EventPassengerDayFacet[];
  /** Inscritos sem poltrona em ao menos um dia ativo. Respeita o escopo, a busca e os dias. */
  withoutSeat!: number;
}

export class PaginatedPassengerResponse {
  data!: EventPassengerResponse[];
  meta!: PaginationMeta;
  financialSummary!: EventPassengerFinancialSummary;
  facets!: EventPassengerFacets;
}
