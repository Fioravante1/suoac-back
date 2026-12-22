import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, Length, Matches } from 'class-validator';
import { toNormalizedEmail } from '../../common/validators/email.transform';
import { PERSON_NAME_LENGTH } from '../../common/validators/name.constants';
import { toTrimmed } from '../../common/validators/text.transform';
import {
  PHONE_DIGITS_MESSAGE,
  PHONE_DIGITS_REGEX,
  toOptionalPhoneDigits,
} from '../../common/validators/phone.constants';

export class PromoteAssistantDto {
  @Transform(({ value }) => toTrimmed(value))
  @IsString()
  @Length(PERSON_NAME_LENGTH.MIN, PERSON_NAME_LENGTH.MAX)
  name!: string;

  @Transform(({ value }) => toNormalizedEmail(value))
  @IsEmail()
  email!: string;

  @IsOptional()
  @Transform(({ value }) => toOptionalPhoneDigits(value))
  @IsString()
  @Matches(PHONE_DIGITS_REGEX, { message: PHONE_DIGITS_MESSAGE })
  phone?: string | null;
}
