import { isRgFormat, normalizeRg } from './rg.util';

describe('rg.util', () => {
  it.each(['12345', '12.345.678-9', '12.345.678-x', '12345678901234'])('deve aceitar o formato de %s', (value) => {
    expect(isRgFormat(value)).toBe(true);
  });

  it.each(['', '1234', '123456789012345', '12 345 678', 'MG1234567', '12345678\n'])(
    'deve recusar o formato de %j',
    (value) => {
      expect(isRgFormat(value)).toBe(false);
    },
  );

  it('deve remover a pontuação e deixar o X maiúsculo', () => {
    expect(normalizeRg('12.345.678-x')).toBe('12345678X');
  });
});
