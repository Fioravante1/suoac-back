import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateMyProfileDto } from './update-my-profile.dto';

async function validatePhone(raw: Record<string, unknown>): Promise<{ dto: UpdateMyProfileDto; errors: string[] }> {
  const dto = plainToInstance(UpdateMyProfileDto, raw);
  const results = await validate(dto);
  const errors = results.flatMap((result) => Object.values(result.constraints ?? {}));
  return { dto, errors };
}

describe('UpdateMyProfileDto', () => {
  it('deve remover a máscara e aceitar celular com 10 ou 11 dígitos', async () => {
    const mobile = await validatePhone({ phone: '(11) 98765-4321' });
    expect(mobile.errors).toEqual([]);
    expect(mobile.dto.phone).toBe('11987654321');

    const landline = await validatePhone({ phone: '(11) 3333-4444' });
    expect(landline.errors).toEqual([]);
    expect(landline.dto.phone).toBe('1133334444');
  });

  it('deve aceitar null e texto em branco para limpar o celular', async () => {
    const withNull = await validatePhone({ phone: null });
    expect(withNull.errors).toEqual([]);
    expect(withNull.dto.phone).toBeNull();

    const withBlank = await validatePhone({ phone: '   ' });
    expect(withBlank.errors).toEqual([]);
    expect(withBlank.dto.phone).toBeNull();
  });

  it('deve aceitar objeto vazio sem alterar o campo', async () => {
    const omitted = await validatePhone({});
    expect(omitted.errors).toEqual([]);
    expect(omitted.dto.phone).toBeUndefined();
  });

  it('deve recusar celular fora do formato de DDD + 8 ou 9 dígitos', async () => {
    const short = await validatePhone({ phone: '98765-4321' });
    expect(short.errors).toContain('O celular deve ter DDD e 8 ou 9 dígitos');

    const nonString = await validatePhone({ phone: 11987654321 });
    expect(nonString.errors.length).toBeGreaterThan(0);
  });
});
