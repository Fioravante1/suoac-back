import { ArrayUnique, IsArray, IsUUID } from 'class-validator';
import { PreviewPassengerImportDto } from './preview-passenger-import.dto';

export class ConfirmPassengerImportDto extends PreviewPassengerImportDto {
  /** Dias do evento, que valem para todos da lista. Lista vazia é recusada pelo service com 422. */
  @IsArray()
  @ArrayUnique()
  @IsUUID('4', { each: true })
  dayIds!: string[];
}
