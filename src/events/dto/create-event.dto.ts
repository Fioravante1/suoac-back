import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CALENDAR_DATE_MESSAGE, CALENDAR_DATE_REGEX } from '../../common/validators/calendar-date.constants';
import { CreateEventDayDto, MAX_EVENT_DAYS } from '../../event-days/dto/create-event-day.dto';
import { EventType } from '../../generated/prisma/enums';
import { requiresEndDate, usesEndDate } from '../event-type.util';

function isPresent(value: string | null | undefined): boolean {
  return value !== undefined && value !== null;
}

/** Com `days`, os dias vêm dele: `date`, `endDate`, `departureTime` e `returnTime` (formato legado) deixam de valer. */
function usesLegacyDays(o: CreateEventDto): boolean {
  return o.days === undefined || o.days === null;
}

export class CreateEventDto {
  @IsString()
  @IsNotEmpty()
  @Length(2, 200)
  title!: string;

  @IsEnum(EventType)
  type!: (typeof EventType)[keyof typeof EventType];

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  ticketPrice!: number;

  @IsString()
  @Matches(CALENDAR_DATE_REGEX, { message: CALENDAR_DATE_MESSAGE })
  @IsISO8601({ strict: true }, { message: CALENDAR_DATE_MESSAGE })
  registrationDeadline!: string;

  @IsString()
  @Matches(CALENDAR_DATE_REGEX, { message: CALENDAR_DATE_MESSAGE })
  @IsISO8601({ strict: true }, { message: CALENDAR_DATE_MESSAGE })
  paymentDeadline!: string;

  @IsString()
  @IsNotEmpty()
  @Length(2, 200)
  venue!: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @Length(2, 300)
  address?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @Length(2, 100)
  city?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @Length(2, 2)
  state?: string;

  @IsOptional()
  @IsString()
  observations?: string;

  /** Quando `true` (padrão), todas as congregações ativas do circuito participam (SUC-102). */
  @IsOptional()
  @IsBoolean()
  allCongregations?: boolean;

  /** Congregações participantes quando `allCongregations` for `false` (SUC-102). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('4', { each: true })
  congregationIds?: string[];

  /** Dias de viagem, de 1 a 14, datas únicas; gravados ordenados por data. Substitui `date`/`endDate`/horários. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_EVENT_DAYS)
  @ValidateNested({ each: true })
  @Type(() => CreateEventDayDto)
  days?: CreateEventDayDto[];

  @ValidateIf(usesLegacyDays)
  @IsString()
  @Matches(CALENDAR_DATE_REGEX, { message: CALENDAR_DATE_MESSAGE })
  @IsISO8601({ strict: true }, { message: CALENDAR_DATE_MESSAGE })
  date?: string;

  @ValidateIf(
    (o: CreateEventDto) =>
      usesLegacyDays(o) && (requiresEndDate(o.type) || (usesEndDate(o.type) && isPresent(o.endDate))),
  )
  @IsString()
  @Matches(CALENDAR_DATE_REGEX, { message: CALENDAR_DATE_MESSAGE })
  @IsISO8601({ strict: true }, { message: CALENDAR_DATE_MESSAGE })
  endDate?: string;

  @ValidateIf(usesLegacyDays)
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{2}:\d{2}$/, { message: 'departureTime deve estar no formato HH:mm' })
  departureTime?: string;

  @ValidateIf(usesLegacyDays)
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{2}:\d{2}$/, { message: 'returnTime deve estar no formato HH:mm' })
  returnTime?: string;
}
