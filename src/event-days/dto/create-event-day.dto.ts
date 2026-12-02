import { IsISO8601, IsNotEmpty, IsString, Matches } from 'class-validator';
import { CALENDAR_DATE_MESSAGE, CALENDAR_DATE_REGEX } from '../../common/validators/calendar-date.constants';

/** Máximo de dias de um evento, contando os cancelados (o dia cancelado segue ocupando a data). */
export const MAX_EVENT_DAYS = 14;

/** Um dia de viagem do evento: serve a `days[]` da criação do evento e a `POST /events/:eventId/days`. */
export class CreateEventDayDto {
  @IsString()
  @Matches(CALENDAR_DATE_REGEX, { message: CALENDAR_DATE_MESSAGE })
  @IsISO8601({ strict: true }, { message: CALENDAR_DATE_MESSAGE })
  date!: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{2}:\d{2}$/, { message: 'departureTime deve estar no formato HH:mm' })
  departureTime!: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{2}:\d{2}$/, { message: 'returnTime deve estar no formato HH:mm' })
  returnTime!: string;
}
