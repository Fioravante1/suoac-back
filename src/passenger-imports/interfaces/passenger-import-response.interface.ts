import type { PassengerLastEventSummary } from '../../passengers/passenger-last-event.util';

/** Problemas da própria planilha, que impedem a confirmação. */
export type PassengerImportProblemStatus = 'INVALID_NAME' | 'INVALID_RG' | 'DUPLICATED_IN_FILE';

export type PassengerImportRowStatus = PassengerImportProblemStatus | 'ALREADY_ENROLLED' | 'EXISTING' | 'NEW';

/** Linha da conferência. O RG não volta: quem enviou já o tem, e `line` identifica a linha. */
export interface PassengerImportPreviewRow {
  line: number;
  status: PassengerImportRowStatus;
  /** Nome que vale: o do cadastro em `EXISTING`, o da planilha nos demais. */
  name: string;
  /** Preenchido só em `EXISTING`. */
  passengerId: string | null;
  /** Preenchido só em `EXISTING`, quando a pessoa já foi inscrita em outro evento. */
  lastEvent: PassengerLastEventSummary | null;
  /** Quem inscreveu, em `ALREADY_ENROLLED`. Sempre `null` para os papéis de congregação. */
  enrolledCongregation: { id: string; name: string } | null;
}

export interface PassengerImportPreviewResponse {
  congregationId: string;
  totalRows: number;
  /** Quantidade de linhas em cada classificação, inclusive as zeradas. */
  countByStatus: Record<PassengerImportRowStatus, number>;
  rows: PassengerImportPreviewRow[];
}

/** Linha recusada na confirmação, em `invalidRows` do `422`. */
export interface PassengerImportInvalidRow {
  line: number;
  status: PassengerImportProblemStatus;
}

export interface PassengerImportDayResult {
  eventDayId: string;
  /** Inscritos nesta importação que ficaram sem poltrona no dia. */
  withoutSeatCount: number;
}

export interface PassengerImportResponse {
  congregationId: string;
  /** Inscrições criadas: cadastros novos e já existentes. */
  enrolledCount: number;
  /** Dos inscritos, quantos ganharam cadastro nesta importação. */
  createdPassengerCount: number;
  /** Linhas ignoradas por já estarem inscritas no evento. */
  alreadyEnrolledCount: number;
  /** Um item por dia escolhido, na ordem do evento. */
  days: PassengerImportDayResult[];
}
