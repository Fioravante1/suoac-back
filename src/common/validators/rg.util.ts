/** Formato aceito para o RG digitado: 5 a 14 caracteres entre dígitos, pontos, hífens e X. */
export const RG_PATTERN = /^[\d.\-xX]{5,14}$/;

export function isRgFormat(value: string): boolean {
  return RG_PATTERN.test(value);
}

/** De 1 a 4 caracteres de RG, com ao menos um dígito. */
const SHORT_RG_PATTERN = /^(?=.*\d)[\d.\-xX]{1,4}$/;

/**
 * Informa se o texto pode ser um RG mais curto que o mínimo do cadastro. O mínimo conta a pontuação:
 * `123-4` é aceito e gravado como `1234`, que sozinho não passa em `isRgFormat`. Curto assim, o texto
 * também pode ser parte de um nome; quem busca precisa considerar os dois.
 */
export function isShortRgFormat(value: string): boolean {
  return SHORT_RG_PATTERN.test(value);
}

/** Forma única do RG, usada na cifra e no índice de busca: sem pontos nem hífens e com X maiúsculo. */
export function normalizeRg(value: string): string {
  return value.replace(/[.-]/g, '').toUpperCase();
}
