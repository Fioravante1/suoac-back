import { Transform } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { toTrimmedOrNull } from '../../common/validators/text.transform';
import { BUS_LABEL_MAX_LENGTH, MAX_BUSES_PER_DAY_BATCH } from '../buses.constants';

export class CreateBusesDto {
  /** Dias que recebem os ônibus; todos do evento da rota. */
  @IsArray()
  @ArrayMinSize(1)
  // O mesmo UUID em maiúsculas e minúsculas é o mesmo dia para o banco.
  @ArrayUnique((id: unknown) => String(id).toLowerCase())
  @IsUUID('4', { each: true })
  eventDayIds!: string[];

  /** Quantos ônibus criar em cada dia. */
  @IsInt()
  @Min(1)
  @Max(MAX_BUSES_PER_DAY_BATCH)
  quantity!: number;

  /** Empresa ou placa, gravada em todos os ônibus do envio. Vazio vale como não informado. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toTrimmedOrNull(value))
  @IsString()
  @MaxLength(BUS_LABEL_MAX_LENGTH)
  label?: string | null;
}
