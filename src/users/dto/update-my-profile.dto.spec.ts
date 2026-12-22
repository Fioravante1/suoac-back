import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateMyProfileDto } from './update-my-profile.dto';

async function validateProfile(raw: Record<string, unknown>): Promise<{ dto: UpdateMyProfileDto; errors: string[] }> {
  const dto = plainToInstance(UpdateMyProfileDto, raw);
  const results = await validate(dto);
  const errors = results.flatMap((result) => Object.values(result.constraints ?? {}));
  return { dto, errors };
}

describe('UpdateMyProfileDto', () => {
  it('deve remover espaços nas pontas e aceitar nome entre 2 e 150 caracteres', async () => {
    const valid = await validateProfile({ name: '  Marcos Oliveira  ' });
    expect(valid.errors).toEqual([]);
    expect(valid.dto.name).toBe('Marcos Oliveira');

    const minLength = await validateProfile({ name: 'Li' });
    expect(minLength.errors).toEqual([]);
    expect(minLength.dto.name).toBe('Li');

    const maxLength = await validateProfile({ name: 'A'.repeat(150) });
    expect(maxLength.errors).toEqual([]);
  });

  it('deve recusar nome nulo, vazio, curto demais, longo demais ou não textual', async () => {
    const withNull = await validateProfile({ name: null });
    expect(withNull.errors).toContain('Informe seu nome.');

    const withBlank = await validateProfile({ name: '   ' });
    expect(withBlank.errors).toContain('Informe seu nome.');

    const tooShort = await validateProfile({ name: 'A' });
    expect(tooShort.errors).toContain('O nome deve ter entre 2 e 150 caracteres.');

    const tooLong = await validateProfile({ name: 'A'.repeat(151) });
    expect(tooLong.errors).toContain('O nome deve ter entre 2 e 150 caracteres.');

    const nonString = await validateProfile({ name: 12345 });
    expect(nonString.errors).toContain('Informe seu nome.');
  });

  it('deve remover a máscara e aceitar celular com 10 ou 11 dígitos', async () => {
    const mobile = await validateProfile({ phone: '(11) 98765-4321' });
    expect(mobile.errors).toEqual([]);
    expect(mobile.dto.phone).toBe('11987654321');

    const landline = await validateProfile({ phone: '(11) 3333-4444' });
    expect(landline.errors).toEqual([]);
    expect(landline.dto.phone).toBe('1133334444');
  });

  it('deve aceitar null e texto em branco para limpar o celular', async () => {
    const withNull = await validateProfile({ phone: null });
    expect(withNull.errors).toEqual([]);
    expect(withNull.dto.phone).toBeNull();

    const withBlank = await validateProfile({ phone: '   ' });
    expect(withBlank.errors).toEqual([]);
    expect(withBlank.dto.phone).toBeNull();
  });

  it('deve aceitar objeto vazio sem alterar os campos', async () => {
    const omitted = await validateProfile({});
    expect(omitted.errors).toEqual([]);
    expect(omitted.dto.name).toBeUndefined();
    expect(omitted.dto.phone).toBeUndefined();
  });

  it('deve recusar celular fora do formato de DDD + 8 ou 9 dígitos', async () => {
    const short = await validateProfile({ phone: '98765-4321' });
    expect(short.errors).toContain('O celular deve ter DDD e 8 ou 9 dígitos');

    const nonString = await validateProfile({ phone: 11987654321 });
    expect(nonString.errors.length).toBeGreaterThan(0);
  });
});
