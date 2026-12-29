import type { PassengerLastEventSummary } from '../../passengers/passenger-last-event.util';

export interface PassengerSuggestionResponse {
  passengerId: string;
  name: string;
  rg: string;
  phone: string | null;
  congregationId: string;
  /** Nome da congregação — presente apenas para roles de circuito. */
  congregationName?: string;
  /** Último evento, fora o atual e os cancelados; `null` para quem nunca viajou. */
  lastEvent: PassengerLastEventSummary | null;
  /** Já há inscrição no evento com o mesmo RG, ainda que por outra congregação. */
  alreadyEnrolled: boolean;
}
