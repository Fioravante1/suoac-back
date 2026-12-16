/**
 * Estruturas de dados para exportação financeira (PDF/XLSX). Definidas em `common`
 * (desacopladas das features) e consumidas por `PdfService` e `XlsxService`. Os
 * services de domínio (Dashboard/Payments) montam estes shapes a partir das suas
 * agregações — os tipos das features são estruturalmente compatíveis com estes.
 */

export interface FinancialExportStatusBreakdown {
  paid: number;
  partial: number;
  pending: number;
  exempt: number;
}

export interface FinancialExportTotals {
  totalPassengers: number;
  totalExpected: string;
  totalReceived: string;
  totalPending: string;
  byStatus: FinancialExportStatusBreakdown;
}

export interface FinancialExportCongregationRow {
  congregationName: string;
  totalPassengers: number;
  totalExpected: string;
  totalReceived: string;
  totalPending: string;
  byStatus: FinancialExportStatusBreakdown;
}

export interface FinancialSummaryExportData {
  eventTitle: string;
  generatedAt: Date;
  generatedByName: string;
  totals: FinancialExportTotals;
  congregations: FinancialExportCongregationRow[];
}

export interface PaymentsExtractRow {
  paidAt: Date;
  passengerName: string;
  congregationName: string;
  amount: string; // "NN.NN"
  observations: string | null;
}

export interface PaymentsExtractExportData {
  eventTitle: string;
  generatedAt: Date;
  generatedByName: string;
  congregationName: string | null; // presente quando filtrado por uma congregação
  rows: PaymentsExtractRow[];
  totalReceived: string; // "NN.NN"
}

export interface RefundsExportCongregationRow {
  congregationName: string;
  totalPassengers: number;
  totalReceived: string;
  totalRefunded: string;
  pendingAmount: string;
  refundedPercentage: number;
  statusLabel: string;
}

export interface RefundsSummaryExportData {
  eventTitle: string;
  generatedAt: Date;
  generatedByName: string;
  totals: {
    affectedPassengers: number;
    paidPassengers: number;
    totalReceived: string;
    totalRefunded: string;
    totalPending: string;
    refundedPercentage: number;
    totalCongregations: number;
    settledCongregations: number;
  };
  congregations: RefundsExportCongregationRow[];
}

/** Resultado padrão de uma exportação binária (consumido pelos controllers `@Res()`). */
export interface ExportFileResult {
  buffer: Buffer;
  filename: string;
  contentType: string;
}
