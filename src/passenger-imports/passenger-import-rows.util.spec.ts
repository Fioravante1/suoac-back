import { checkRows } from './passenger-import-rows.util';

const hashRg = (normalizedRg: string): string => `hash:${normalizedRg}`;

function problemsOf(rows: { name: string; rg: string }[]): (string | null)[] {
  return checkRows(
    rows.map((row, index) => ({ line: index + 1, ...row })),
    hashRg,
  ).map(({ problem }) => problem);
}

describe('checkRows', () => {
  it('deve aparar o nome e normalizar o RG da linha válida', () => {
    expect(checkRows([{ line: 7, name: '  Ana Lima ', rg: ' 12.345.678-x ' }], hashRg)).toEqual([
      { line: 7, name: 'Ana Lima', normalizedRg: '12345678X', rgHash: 'hash:12345678X', problem: null },
    ]);
  });

  it.each(['', '   ', 'A', ' A ', 'x'.repeat(201)])('deve marcar INVALID_NAME para o nome %j', (name) => {
    expect(problemsOf([{ name, rg: '123456789' }])).toEqual(['INVALID_NAME']);
  });

  it.each(['Al', 'x'.repeat(200)])('deve aceitar o nome no limite do tamanho', (name) => {
    expect(problemsOf([{ name, rg: '123456789' }])).toEqual([null]);
  });

  it.each(['', '1234', '123456789012345', 'MG123456', '-----', '.-.-.-'])(
    'deve marcar INVALID_RG para o RG %j',
    (rg) => {
      expect(problemsOf([{ name: 'Ana', rg }])).toEqual(['INVALID_RG']);
    },
  );

  it('deve dar precedência ao nome quando o RG também é inválido', () => {
    expect(problemsOf([{ name: '', rg: '' }])).toEqual(['INVALID_NAME']);
  });

  it('deve marcar só as repetições, comparando o RG normalizado', () => {
    expect(
      problemsOf([
        { name: 'Ana', rg: '12.345.678-X' },
        { name: 'Bia', rg: '12345678x' },
        { name: 'Caio', rg: '12345678-X' },
      ]),
    ).toEqual([null, 'DUPLICATED_IN_FILE', 'DUPLICATED_IN_FILE']);
  });

  it('não deve contar a linha com nome inválido como primeira ocorrência do RG', () => {
    expect(
      problemsOf([
        { name: '', rg: '123456789' },
        { name: 'Bia', rg: '123456789' },
      ]),
    ).toEqual(['INVALID_NAME', null]);
  });
});
