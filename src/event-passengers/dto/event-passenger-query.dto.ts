import { Transform } from 'class-transformer';
import { IsArray, IsBoolean, IsEnum, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { toTrimmed, toTrimmedOrNull } from '../../common/validators/text.transform';
import { PaymentStatus } from '../../generated/prisma/enums';

export const DAYS_MATCH_MODES = ['any', 'all'] as const;
export type DaysMatchMode = (typeof DAYS_MATCH_MODES)[number];

export const EVENT_PASSENGER_SORTS = ['name', 'congregation', 'openAmount', 'recent'] as const;
export type EventPassengerSort = (typeof EVENT_PASSENGER_SORTS)[number];

/**
 * Normaliza um parâmetro de query que pode chegar como valor único
 * (`?eventDayIds=a`), múltiplo (`?eventDayIds=a&eventDayIds=b`) ou separado por
 * vírgula (`?eventDayIds=a,b`). Aplica `trim` e remove duplicados, mas **não**
 * descarta itens vazios: uma string vazia é preservada para que a validação
 * `@IsUUID` falhe (evita filtro silencioso) em vez de sumir sem erro.
 */
function toStringArray(value: unknown): string[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const items: unknown[] = Array.isArray(value) ? value : [value];
  // Apenas itens string são considerados (query params chegam como string);
  // cada um pode conter CSV. Itens vazios são preservados de propósito para que
  // a validação @IsUUID falhe (evita filtro silencioso).
  const normalized = items.flatMap((item) =>
    typeof item === 'string' ? item.split(',').map((part) => part.trim()) : [],
  );
  return [...new Set(normalized)];
}

/**
 * Converte só `'true'` e `'false'`. Qualquer outro valor segue intacto, para que
 * `@IsBoolean` o recuse em vez de virar um filtro silencioso.
 */
function toStrictBoolean(value: unknown): unknown {
  if (value === 'true') {
    return true;
  }

  if (value === 'false') {
    return false;
  }

  return value;
}

export class EventPassengerQueryDto extends PaginationQueryDto {
  /** Filtro por status de pagamento (disponível para todos os roles). */
  @IsOptional()
  @IsEnum(PaymentStatus)
  paymentStatus?: PaymentStatus;

  /** Filtra por congregação — roles de circuito; roles de congregação só a própria. */
  @IsOptional()
  @IsUUID('4')
  congregationId?: string;

  /**
   * Busca por nome parcial (case-insensitive) ou por RG completo, com ou sem pontuação (todos os
   * roles). Prevalece sobre `name` quando os dois são informados; vazio ou só com espaços, conta como
   * não informado, e `name` volta a valer.
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Transform(({ value }: { value: unknown }) => toTrimmedOrNull(value) ?? undefined)
  q?: string;

  /** Busca parcial, case-insensitive, pelo nome do passageiro (todos os roles). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Transform(({ value }: { value: unknown }) => toTrimmed(value))
  name?: string;

  /** Filtra inscritos pelos dias informados, combinados conforme `daysMatch` — todos os roles. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toStringArray(value))
  @IsArray()
  @IsUUID('4', { each: true })
  eventDayIds?: string[];

  /** Como combinar `eventDayIds`: `any` (ao menos um dos dias) ou `all` (todos os dias). */
  @IsOptional()
  @IsIn(DAYS_MATCH_MODES)
  daysMatch?: DaysMatchMode = 'any';

  /** Ordenação da lista: nome, congregação, maior valor em aberto ou inscrição mais recente. */
  @IsOptional()
  @IsIn(EVENT_PASSENGER_SORTS)
  sort?: EventPassengerSort = 'name';

  /** `true` filtra quem está sem poltrona em ao menos um dia ativo; `false` não filtra. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toStrictBoolean(value))
  @IsBoolean()
  withoutSeat?: boolean;
}
