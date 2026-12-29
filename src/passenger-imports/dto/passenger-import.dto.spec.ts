import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { flattenValidationErrors } from '../../common/validation/validation-exception.factory';
import { ConfirmPassengerImportDto } from './confirm-passenger-import.dto';
import { PreviewPassengerImportDto } from './preview-passenger-import.dto';

const DAY_ID = '11111111-1111-4111-8111-111111111111';

function buildRows(total: number): object[] {
  return Array.from({ length: total }, (_, index) => ({ line: index + 1, name: 'Ana Lima', rg: '123456789' }));
}

async function errorFields(
  dto: typeof PreviewPassengerImportDto | typeof ConfirmPassengerImportDto,
  raw: Record<string, unknown>,
): Promise<string[]> {
  return flattenValidationErrors(await validate(plainToInstance(dto, raw))).map(({ field }) => field);
}

describe('PreviewPassengerImportDto', () => {
  it.each([1, 500])('deve aceitar %i linha(s)', async (total) => {
    expect(await errorFields(PreviewPassengerImportDto, { rows: buildRows(total) })).toEqual([]);
  });

  it.each([0, 501])('deve recusar %i linhas', async (total) => {
    expect(await errorFields(PreviewPassengerImportDto, { rows: buildRows(total) })).toEqual(['rows']);
  });

  it('deve recusar a falta de rows', async () => {
    expect(await errorFields(PreviewPassengerImportDto, {})).toContain('rows');
  });

  it('deve aceitar nome e RG malformados, que o service classifica', async () => {
    const rows = [
      { line: 1, name: '', rg: '' },
      { line: 2, name: 'x'.repeat(300), rg: 'sem rg' },
    ];

    expect(await errorFields(PreviewPassengerImportDto, { rows })).toEqual([]);
  });

  it.each([
    ['line', { line: 0, name: 'Ana', rg: '12345' }],
    ['line', { line: 1.5, name: 'Ana', rg: '12345' }],
    ['name', { line: 1, rg: '12345' }],
    ['rg', { line: 1, name: 'Ana', rg: 12345 }],
  ])('deve apontar %s com tipo errado na linha', async (field, row) => {
    expect(await errorFields(PreviewPassengerImportDto, { rows: [row] })).toContain(`rows.0.${field}`);
  });

  it('deve recusar congregationId que não é UUID', async () => {
    expect(await errorFields(PreviewPassengerImportDto, { rows: buildRows(1), congregationId: 'x' })).toEqual([
      'congregationId',
    ]);
  });
});

describe('ConfirmPassengerImportDto', () => {
  it('deve aceitar a lista de dias vazia, que o service recusa com 422', async () => {
    expect(await errorFields(ConfirmPassengerImportDto, { rows: buildRows(1), dayIds: [] })).toEqual([]);
  });

  it.each([[undefined], ['x'], [['x']], [[DAY_ID, DAY_ID]]])('deve recusar dayIds %j', async (dayIds) => {
    expect(await errorFields(ConfirmPassengerImportDto, { rows: buildRows(1), dayIds })).toContain('dayIds');
  });

  it('deve manter as regras de rows da conferência', async () => {
    expect(await errorFields(ConfirmPassengerImportDto, { rows: buildRows(501), dayIds: [DAY_ID] })).toEqual(['rows']);
  });
});
