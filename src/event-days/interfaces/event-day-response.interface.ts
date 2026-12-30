import { ApiProperty } from '@nestjs/swagger';
import { EventDayStatus } from '../../generated/prisma/enums';

/**
 * Representacao de um EventDay na API.
 * Usado como tipo de retorno nos controllers e services.
 */
export class EventDayResponse {
  id!: string;
  dayNumber!: number;
  date!: Date;
  label!: string;
  departureTime!: string;
  returnTime!: string;
  @ApiProperty({ enum: EventDayStatus, enumName: 'EventDayStatus' })
  status!: string;
  eventId!: string;
}
