import type { CongregationListStatus } from '../../generated/prisma/enums';

export interface OverviewCongregationRow {
  congregationId: string;
  name: string;
  passengers: number;
  /** Isentos não entram nos valores nem no percentual. */
  totalExpected: string;
  totalReceived: string;
  /** Inteiro de 0 a 100; `null` sem inscritos ou sem valor a receber. */
  paidPercentage: number | null;
  listStatus: CongregationListStatus;
}

export interface PassengersWithoutSeatAlert {
  type: 'PASSENGERS_WITHOUT_SEAT';
  severity: 'critical';
  eventDayId: string;
  dayLabel: string;
  withoutSeat: number;
}

export interface DayCapacityAlert {
  type: 'DAY_CAPACITY';
  severity: 'critical' | 'warning';
  eventDayId: string;
  dayLabel: string;
  occupied: number;
  capacity: number;
  free: number;
  /** Arredondado para baixo, para nunca contradizer a severidade. */
  percentage: number;
}

export interface CongregationWithoutPassengersAlert {
  type: 'CONGREGATION_WITHOUT_PASSENGERS';
  severity: 'warning';
  count: number;
  congregations: { congregationId: string; name: string }[];
}

export interface RegistrationDeadlineAlert {
  type: 'REGISTRATION_DEADLINE';
  severity: 'warning';
  registrationDeadline: Date;
  /** Dias de calendário em São Paulo; `0` no último dia. */
  daysRemaining: number;
  pendingListsCount: number;
}

export interface LowestPaymentAlert {
  type: 'LOWEST_PAYMENT';
  severity: 'warning';
  congregationId: string;
  name: string;
  paidPercentage: number;
  pendingAmount: string;
}

export interface PendingPaymentsAlert {
  type: 'PENDING_PAYMENTS';
  severity: 'warning';
  count: number;
  amount: string;
}

export type OverviewAlert =
  | PassengersWithoutSeatAlert
  | DayCapacityAlert
  | CongregationWithoutPassengersAlert
  | RegistrationDeadlineAlert
  | LowestPaymentAlert
  | PendingPaymentsAlert;

export interface EventOverviewResponse {
  congregations: OverviewCongregationRow[];
  alerts: OverviewAlert[];
}
