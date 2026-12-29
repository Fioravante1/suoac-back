import { isRgFormat, isShortRgFormat, normalizeRg } from './rg.util';

describe('rg.util', () => {
  describe('isRgFormat', () => {
    it.each(['12345', '12.345.678-9', '123456789', '12.345.678-x', '1234567X', '12345678901234'])(
      'deve aceitar o formato de %s',
      (value) => {
        expect(isRgFormat(value)).toBe(true);
      },
    );

    it.each(['', '1234', '123456789012345', 'joão', 'Ana 12345', '12 345 678', 'MG1234567', '12345678\n'])(
      'deve recusar o formato de %j',
      (value) => {
        expect(isRgFormat(value)).toBe(false);
      },
    );
  });

  describe('isShortRgFormat', () => {
    it.each(['1234', '123x', '12-3', '123'])('deve reconhecer %s como possível RG curto', (value) => {
      expect(isShortRgFormat(value)).toBe(true);
    });

    it.each(['', '12345', '123-4', 'xx', '--', 'Ana', 'Ana1', '1 23'])(
      'não deve reconhecer "%s" como possível RG curto',
      (value) => {
        expect(isShortRgFormat(value)).toBe(false);
      },
    );
  });

  describe('normalizeRg', () => {
    it.each(['123-4', '1.2.34'])('deve reduzir %s, aceito no cadastro, a 1234', (value) => {
      expect(isRgFormat(value)).toBe(true);
      expect(normalizeRg(value)).toBe('1234');
    });

    it('deve remover pontos e hífens', () => {
      expect(normalizeRg('12.345.678-9')).toBe('123456789');
    });

    it('deve remover a pontuação e deixar o X maiúsculo', () => {
      expect(normalizeRg('12.345.678-x')).toBe('12345678X');
    });

    it('deve manter o RG que já está normalizado', () => {
      expect(normalizeRg('12345678X')).toBe('12345678X');
    });
  });
});
