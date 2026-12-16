export type CongregationRefundStatus = 'PENDING' | 'IN_PROGRESS' | 'REFUNDED';

export interface RefundResponse {
  id: string;
  eventId: string;
  congregationId: string;
  congregationName: string;
  amount: string;
  refundedAt: Date;
  observations: string | null;
  registeredById: string;
  createdAt: Date;
}

export interface CongregationRefundSummary {
  congregationId: string;
  congregationName: string;
  totalPassengers: number;
  paidPassengers: number;
  totalReceived: string;
  totalRefunded: string;
  pendingAmount: string;
  refundedPercentage: number;
  status: CongregationRefundStatus;
}

export interface EventRefundsTotals {
  affectedPassengers: number;
  affectedCongregations: number;
  paidPassengers: number;
  totalReceived: string;
  totalRefunded: string;
  totalPending: string;
  refundedPercentage: number;
  totalCongregations: number;
  settledCongregations: number;
}

export interface EventRefundsSummaryResponse {
  totals: EventRefundsTotals;
  congregations: CongregationRefundSummary[];
}
