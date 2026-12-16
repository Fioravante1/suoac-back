import { IsIn, IsOptional } from 'class-validator';
import type { ExportFormat } from '../../common/export/export.constants';

export class ExportRefundsQueryDto {
  @IsOptional()
  @IsIn(['pdf', 'xlsx'])
  format?: ExportFormat;
}
