import { IsISO8601, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';

export class CreateRefundDto {
  @IsUUID('4')
  congregationId!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @IsISO8601({ strict: true, strictSeparator: true })
  refundedAt!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  observations?: string;
}
