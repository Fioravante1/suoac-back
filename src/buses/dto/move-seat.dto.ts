import { IsInt, IsUUID, Min } from 'class-validator';

export class MoveSeatDto {
  @IsUUID('4')
  busId!: string;

  /** O teto é a capacidade do ônibus de destino, conferida no service. */
  @IsInt()
  @Min(1)
  seatNumber!: number;
}
