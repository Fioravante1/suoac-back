import type { PassengerLastEventSummary } from '../../passengers/passenger-last-event.util';

export class SuggestionLastEventResponse implements PassengerLastEventSummary {
  id!: string;
  title!: string;
  /** Data do primeiro dia do evento, AAAA-MM-DD. */
  startDate!: string;
}

export class PassengerSuggestionResponse {
  passengerId!: string;
  name!: string;
  rg!: string;
  phone!: string | null;
  congregationId!: string;
  /** Nome da congregação — presente apenas para roles de circuito. */
  congregationName?: string;
  /** Último evento, fora o atual e os cancelados; `null` para quem nunca viajou. */
  lastEvent!: SuggestionLastEventResponse | null;
  /** Já há inscrição no evento com o mesmo RG, ainda que por outra congregação. */
  alreadyEnrolled!: boolean;
}
