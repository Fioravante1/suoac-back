import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, Length, Matches, ValidateIf } from 'class-validator';
import { PERSON_NAME_LENGTH } from '../../common/validators/name.constants';
import {
  PHONE_DIGITS_MESSAGE,
  PHONE_DIGITS_REGEX,
  toOptionalPhoneDigits,
} from '../../common/validators/phone.constants';
import { toTrimmed } from '../../common/validators/text.transform';

const NAME_REQUIRED_MESSAGE = 'Informe seu nome.';
const NAME_LENGTH_MESSAGE = `O nome deve ter entre ${PERSON_NAME_LENGTH.MIN} e ${PERSON_NAME_LENGTH.MAX} caracteres.`;

export class UpdateMyProfileDto {
  /** Nome de exibição do próprio usuário. Opcional para manter o atual; quando enviado, não aceita null nem vazio. */
  @ValidateIf((dto: UpdateMyProfileDto) => dto.name !== undefined)
  @Transform(({ value }) => toTrimmed(value))
  @IsString({ message: NAME_REQUIRED_MESSAGE })
  @IsNotEmpty({ message: NAME_REQUIRED_MESSAGE })
  @Length(PERSON_NAME_LENGTH.MIN, PERSON_NAME_LENGTH.MAX, { message: NAME_LENGTH_MESSAGE })
  name?: string;

  /** Celular com DDD (8 ou 9 dígitos). Aceita máscara; null ou texto em branco remove o número. */
  @IsOptional()
  @Transform(({ value }) => toOptionalPhoneDigits(value))
  @IsString({ message: PHONE_DIGITS_MESSAGE })
  @Matches(PHONE_DIGITS_REGEX, { message: PHONE_DIGITS_MESSAGE })
  phone?: string | null;
}
