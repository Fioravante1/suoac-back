/**
 * Transformer de DTO: apara os espaços das pontas de um texto.
 *
 * Valor que não é texto segue intacto, para a validação do DTO recusá-lo com a
 * mensagem certa em vez de o transformer lançar.
 */
export function toTrimmed(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/** Como `toTrimmed`, mas texto vazio vira `null`: serve a campo opcional em que vazio é "não informado". */
export function toTrimmedOrNull(value: unknown): unknown {
  const trimmed = toTrimmed(value);

  return trimmed === '' ? null : trimmed;
}
