import { OCCUPANCY_CRITICAL_THRESHOLD, OCCUPANCY_WARNING_THRESHOLD } from '../buses/buses.constants';
import type { EventDayOccupancyResponse } from '../buses/interfaces/event-occupancy-response.interface';
import { subtractMoney } from '../common/money/money.util';
import { calendarDaysBetween } from '../events/event-calendar.util';
import { EventDayStatus, EventStatus } from '../generated/prisma/enums';
import { REGISTRATION_DEADLINE_ALERT_DAYS } from './event-overview.constants';
import type {
  CongregationWithoutPassengersAlert,
  DayCapacityAlert,
  LowestPaymentAlert,
  OverviewAlert,
  OverviewCongregationRow,
  PassengersWithoutSeatAlert,
  PendingPaymentsAlert,
  RegistrationDeadlineAlert,
} from './interfaces/event-overview-response.interface';

export interface OverviewAlertsInput {
  event: { status: EventStatus; registrationDeadline: Date };
  days: EventDayOccupancyResponse[];
  /** Na ordem do ranking: maior percentual primeiro. */
  congregations: OverviewCongregationRow[];
  /** Congregações ativas que não finalizaram a lista. A desativada não consegue finalizar. */
  pendingListsCount: number;
  pendingPayments: { count: number; amount: string };
  now: Date;
}

/** Pendências do evento, na ordem em que o desenho as mostra. */
export function buildOverviewAlerts(input: OverviewAlertsInput): OverviewAlert[] {
  const activeDays = input.days.filter((day) => day.status === EventDayStatus.ACTIVE);

  return [
    ...activeDays.flatMap(withoutSeatAlert),
    ...activeDays.flatMap(dayCapacityAlert),
    ...withoutPassengersAlert(input.congregations),
    ...registrationDeadlineAlert(input),
    ...lowestPaymentAlert(input.congregations),
    ...pendingPaymentsAlert(input.pendingPayments),
  ];
}

function withoutSeatAlert(day: EventDayOccupancyResponse): PassengersWithoutSeatAlert[] {
  if (day.withoutSeat === 0) {
    return [];
  }

  return [
    {
      type: 'PASSENGERS_WITHOUT_SEAT',
      severity: 'critical',
      eventDayId: day.eventDayId,
      dayLabel: day.label,
      withoutSeat: day.withoutSeat,
    },
  ];
}

function dayCapacityAlert(day: EventDayOccupancyResponse): DayCapacityAlert[] {
  if (day.capacity === 0) {
    return [];
  }

  const percentage = Math.floor((day.occupied * 100) / day.capacity);

  if (percentage < OCCUPANCY_WARNING_THRESHOLD) {
    return [];
  }

  return [
    {
      type: 'DAY_CAPACITY',
      severity: percentage >= OCCUPANCY_CRITICAL_THRESHOLD ? 'critical' : 'warning',
      eventDayId: day.eventDayId,
      dayLabel: day.label,
      occupied: day.occupied,
      capacity: day.capacity,
      free: day.free,
      percentage,
    },
  ];
}

function withoutPassengersAlert(rows: OverviewCongregationRow[]): CongregationWithoutPassengersAlert[] {
  const congregations = rows
    .filter((row) => row.passengers === 0)
    .map(({ congregationId, name }) => ({ congregationId, name }));

  if (congregations.length === 0) {
    return [];
  }

  return [{ type: 'CONGREGATION_WITHOUT_PASSENGERS', severity: 'warning', count: congregations.length, congregations }];
}

function registrationDeadlineAlert({
  event,
  now,
  pendingListsCount,
}: OverviewAlertsInput): RegistrationDeadlineAlert[] {
  const { status, registrationDeadline } = event;

  // O ciclo de vida encerra o evento por agendamento: ele pode seguir OPEN logo após o prazo.
  if (status !== EventStatus.OPEN || now > registrationDeadline) {
    return [];
  }

  const daysRemaining = calendarDaysBetween(now, registrationDeadline);

  if (daysRemaining > REGISTRATION_DEADLINE_ALERT_DAYS) {
    return [];
  }

  return [
    { type: 'REGISTRATION_DEADLINE', severity: 'warning', registrationDeadline, daysRemaining, pendingListsCount },
  ];
}

function lowestPaymentAlert(rows: OverviewCongregationRow[]): LowestPaymentAlert[] {
  const [lowest] = rows
    .flatMap((row) => (row.paidPercentage === null ? [] : [{ ...row, paidPercentage: row.paidPercentage }]))
    .filter((row) => row.paidPercentage < 100)
    .sort((a, b) => a.paidPercentage - b.paidPercentage);

  if (!lowest) {
    return [];
  }

  return [
    {
      type: 'LOWEST_PAYMENT',
      severity: 'warning',
      congregationId: lowest.congregationId,
      name: lowest.name,
      paidPercentage: lowest.paidPercentage,
      pendingAmount: subtractMoney(lowest.totalExpected, lowest.totalReceived),
    },
  ];
}

function pendingPaymentsAlert({ count, amount }: OverviewAlertsInput['pendingPayments']): PendingPaymentsAlert[] {
  if (count === 0) {
    return [];
  }

  return [{ type: 'PENDING_PAYMENTS', severity: 'warning', count, amount }];
}
