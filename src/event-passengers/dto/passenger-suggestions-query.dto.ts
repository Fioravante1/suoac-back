import { Transform, Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { toTrimmed } from '../../common/validators/text.transform';

export class PassengerSuggestionsQueryDto {
  /**
   * Parte do nome (mínimo de 2 caracteres, sem diferenciar maiúsculas nem acentos) ou RG completo,
   * com ou sem pontuação. O mínimo vale para os dois.
   */
  @Transform(({ value }: { value: unknown }) => toTrimmed(value))
  @IsString({ message: 'q deve ser um texto' })
  @MinLength(2, { message: 'q deve ter ao menos 2 caracteres' })
  @MaxLength(200, { message: 'q deve ter no máximo 200 caracteres' })
  q!: string;

  /** Quantidade máxima de sugestões. */
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'limit deve ser um número inteiro' })
  @Min(1, { message: 'limit deve ser no mínimo 1' })
  @Max(20, { message: 'limit deve ser no máximo 20' })
  limit?: number = 5;

  /** Filtra por congregação — roles de circuito; roles de congregação só as próprias. */
  @IsOptional()
  @IsUUID(undefined, { message: 'congregationId deve ser um UUID' })
  congregationId?: string;
}
