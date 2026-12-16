import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches } from 'class-validator';
import {
  PHONE_DIGITS_MESSAGE,
  PHONE_DIGITS_REGEX,
  toOptionalPhoneDigits,
} from '../../common/validators/phone.constants';

export class UpdateMyProfileDto {
  @IsOptional()
  @Transform(({ value }) => toOptionalPhoneDigits(value))
  @IsString()
  @Matches(PHONE_DIGITS_REGEX, { message: PHONE_DIGITS_MESSAGE })
  phone?: string | null;
}
