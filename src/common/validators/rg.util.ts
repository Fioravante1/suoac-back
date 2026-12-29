/** Formato aceito para o RG digitado: 5 a 14 caracteres entre dígitos, pontos, hífens e X. */
export const RG_PATTERN = /^[\d.\-xX]{5,14}$/;

export function isRgFormat(value: string): boolean {
  return RG_PATTERN.test(value);
}

/** Forma única do RG, usada na cifra e no índice de busca: sem pontos nem hífens e com X maiúsculo. */
export function normalizeRg(value: string): string {
  return value.replace(/[.-]/g, '').toUpperCase();
}
