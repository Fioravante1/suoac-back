import { ApiProperty } from '@nestjs/swagger';
import { type PaginatedResponse, PaginationMeta } from '../../common/interfaces/paginated-response.interface';
import { EventDayResponse } from '../../event-days/interfaces/event-day-response.interface';
import { EventStatus, EventType } from '../../generated/prisma/enums';

export class EventCancelledByResponse {
  id!: string;
  name!: string;
}

/**
 * Representacao de um Event na API.
 * Usado como tipo de retorno nos controllers e services.
 */
export class EventResponse {
  id!: string;
  title!: string;
  @ApiProperty({ enum: EventType, enumName: 'EventType' })
  type!: string;
  ticketPrice!: string;
  @ApiProperty({ enum: EventStatus, enumName: 'EventStatus' })
  status!: string;
  /** `true` quando todas as congregações ativas do circuito participam; `false` quando há lista explícita. */
  allCongregations!: boolean;
  /** UUIDs ordenados das congregações participantes quando `allCongregations === false`; `[]` quando `true`. */
  congregationIds!: string[];
  /** Último instante do dia do prazo em São Paulo: "até 12/10" é `2026-10-13T02:59:59.999Z`. */
  registrationDeadline!: Date;
  /** Mesma regra de `registrationDeadline`. */
  paymentDeadline!: Date;
  /** Quando as inscrições abriram (a publicação do rascunho); `null` em rascunho e em evento antigo sem registro. */
  publishedAt!: Date | null;
  /**
   * Quando as inscrições encerraram: o encerramento manual ou, pelo ciclo de vida, o próprio prazo.
   * `null` enquanto estão abertas e em evento antigo sem registro.
   */
  registrationClosedAt!: Date | null;
  cancelledAt!: Date | null;
  cancelledBy!: EventCancelledByResponse | null;
  venue!: string;
  /** `null` nos eventos criados pelo formulário novo, que informa só o local (`venue`). */
  address!: string | null;
  city!: string | null;
  state!: string | null;
  observations!: string | null;
  circuitId!: string;
  createdById!: string;
  createdAt!: Date;
  updatedAt!: Date;
}

/**
 * Event com os dias, ordenados por `dayNumber`. E o formato do detalhe, da listagem
 * do circuito e do evento atual: o tipo obriga quem os devolve a carregar os dias.
 */
export class EventWithDaysResponse extends EventResponse {
  days!: EventDayResponse[];
}

export class PaginatedEventsResponse implements PaginatedResponse<EventWithDaysResponse> {
  data!: EventWithDaysResponse[];
  meta!: PaginationMeta;
}
