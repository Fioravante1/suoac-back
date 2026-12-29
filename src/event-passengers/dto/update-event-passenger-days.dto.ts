import { ArrayMinSize, ArrayUnique, IsArray, IsUUID } from 'class-validator';

export class UpdateEventPassengerDaysDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique({ message: 'Os dias não podem se repetir' })
  @IsUUID('4', { each: true })
  dayIds!: string[];
}
