import { toTrimmed, toTrimmedOrNull } from './text.transform';

describe('toTrimmed', () => {
  it('deve tirar os espaços das pontas e manter os do meio', () => {
    expect(toTrimmed('  Maria   Souza  ')).toBe('Maria   Souza');
  });

  it('deve tirar quebras de linha e tabulações das pontas', () => {
    expect(toTrimmed('\t Maria \n')).toBe('Maria');
  });

  it.each([[undefined], [null], [42], [{}], [['a']]])(
    'deve deixar %j passar sem mexer, para a validação recusar',
    (input) => {
      expect(toTrimmed(input)).toBe(input);
    },
  );
});

describe('toTrimmedOrNull', () => {
  it.each([[''], ['   ']])('deve transformar %j em null', (input) => {
    expect(toTrimmedOrNull(input)).toBeNull();
  });

  it('deve aparar o texto preenchido', () => {
    expect(toTrimmedOrNull('  ABC-1234 ')).toBe('ABC-1234');
  });

  it.each([[undefined], [0], [false]])('deve deixar %j passar sem mexer, para a validação recusar', (input) => {
    expect(toTrimmedOrNull(input)).toBe(input);
  });
});
