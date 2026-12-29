import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsObject, IsOptional, IsUUID, ValidateNested } from 'class-validator';
import { PASSENGER_IMPORT_MAX_ROWS } from '../passenger-import.constants';
import { PassengerImportRowDto } from './passenger-import-row.dto';

export class PreviewPassengerImportDto {
  /**
   * Congregação da lista. Obrigatória para os papéis do circuito e para quem tem mais de uma
   * congregação participante do evento; sem ela, a API responde 422.
   */
  @IsOptional()
  @IsUUID()
  congregationId?: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'Envie ao menos uma linha' })
  @ArrayMaxSize(PASSENGER_IMPORT_MAX_ROWS, {
    message: `A lista pode ter no máximo ${PASSENGER_IMPORT_MAX_ROWS} linhas`,
  })
  // O `ValidateNested` aceita uma lista dentro da lista (`[[]]`), que quebraria a leitura da linha.
  @IsObject({ each: true, message: 'Cada linha precisa ser um objeto com line, name e rg' })
  @ValidateNested({ each: true })
  @Type(() => PassengerImportRowDto)
  rows!: PassengerImportRowDto[];
}
