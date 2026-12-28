export interface DashboardEventDayInfo {
  id: string;
  date: Date;
  label: string;
  dayNumber: number;
  status: string;
  /**
   * Poltronas livres no circuito inteiro nesse dia; `null` quando o dia não tem ônibus ou foi
   * cancelado. Só a contagem: nada de quem ocupa as outras poltronas.
   */
  freeSeats: number | null;
}

export interface DashboardEventInfo {
  id: string;
  title: string;
  type: string;
  status: string;
  ticketPrice: string;
  registrationDeadline: Date;
  paymentDeadline: Date;
  venue: string;
  address: string | null;
  city: string | null;
  state: string | null;
  days: DashboardEventDayInfo[];
}

export interface DashboardCongregationInfo {
  id: string;
  name: string;
  listStatus: string;
}

export interface DashboardStats {
  totalPassengers: number;
  totalExpected: string;
  totalReceived: string;
  totalPending: string;
}

export interface DashboardPaymentBreakdown {
  paid: number;
  partial: number;
  pending: number;
  exempt: number;
}

export interface DashboardPendingPassenger {
  id: string;
  passengerName: string;
  totalAmount: string;
  paidAmount: string;
  pendingAmount: string;
  paymentStatus: string;
}

export interface DashboardDayCount {
  eventDayId: string;
  dayNumber: number;
  label: string;
  date: Date;
  totalPassengers: number;
  /** O mesmo valor de `event.days[].freeSeats`: do circuito inteiro, não da congregação. */
  freeSeats: number | null;
}

export interface DashboardResponse {
  event: DashboardEventInfo;
  congregation: DashboardCongregationInfo | null;
  stats: DashboardStats;
  paymentBreakdown: DashboardPaymentBreakdown;
  pendingPassengers: DashboardPendingPassenger[];
  totalPendingPassengers: number;
  /**
   * Quanto falta receber de quem está pendente ou parcial. Difere de `stats.totalPending`, que é
   * líquido: nele, o crédito de quem pagou a mais abate a dívida dos outros.
   */
  totalOutstanding: string;
  /**
   * Inscritos por dia do evento, escopado por role (circuito = evento inteiro;
   * congregação = própria congregação). Vazio para eventos de um único dia
   * (assembleia), pois o total de inscritos já atende.
   */
  passengersByDay: DashboardDayCount[];
}
