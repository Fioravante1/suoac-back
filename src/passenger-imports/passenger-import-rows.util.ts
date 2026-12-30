import { length } from 'class-validator';
import { isRgFormat, normalizeRg } from '../common/validators/rg.util';
import type { PassengerImportRowDto } from './dto/passenger-import-row.dto';
import type { PassengerImportProblemStatus } from './interfaces/passenger-import-response.interface';

/** Mesmos limites do `CreatePassengerDto`. */
const NAME_LENGTH = { MIN: 2, MAX: 200 } as const;

export interface ProblemRow {
  line: number;
  name: string;
  problem: PassengerImportProblemStatus;
}

export interface ValidRow {
  line: number;
  name: string;
  normalizedRg: string;
  rgHash: string;
  problem: null;
}

export type CheckedRow = ProblemRow | ValidRow;

export function isValidRow(row: CheckedRow): row is ValidRow {
  return row.problem === null;
}

export function isProblemRow(row: CheckedRow): row is ProblemRow {
  return row.problem !== null;
}

function checkRow(row: PassengerImportRowDto, hashRg: (normalizedRg: string) => string): CheckedRow {
  const { line } = row;
  const name = row.name.trim();
  const rg = row.rg.trim();

  if (!length(name, NAME_LENGTH.MIN, NAME_LENGTH.MAX)) {
    return { line, name, problem: 'INVALID_NAME' };
  }

  const normalizedRg = normalizeRg(rg);

  // O formato aceita pontos e hífens: `-----` passa por ele e não sobra nenhum dígito.
  if (!isRgFormat(rg) || normalizedRg === '') {
    return { line, name, problem: 'INVALID_RG' };
  }

  return { line, name, normalizedRg, rgHash: hashRg(normalizedRg), problem: null };
}

/**
 * Classifica o que dá para saber só pela planilha. Precedência: nome, RG e repetição. A primeira
 * linha válida com um RG continua válida; linha com problema não conta como primeira ocorrência.
 */
export function checkRows(rows: PassengerImportRowDto[], hashRg: (normalizedRg: string) => string): CheckedRow[] {
  const seenHashes = new Set<string>();

  return rows.map((row) => {
    const checked = checkRow(row, hashRg);

    if (!isValidRow(checked)) {
      return checked;
    }

    if (seenHashes.has(checked.rgHash)) {
      return { line: checked.line, name: checked.name, problem: 'DUPLICATED_IN_FILE' };
    }

    seenHashes.add(checked.rgHash);

    return checked;
  });
}
