/**
 * Espera crescente por conta no login (SUC-177).
 *
 * A posição é o número do erro seguido, e o valor é a espera, em segundos, que ele abre: os quatro
 * primeiros não custam nada, do quinto em diante a espera dobra, e o último valor é o teto.
 *
 * O teto é curto de propósito. A espera vale também para a dona da conta, então ele limita quanto
 * alguém de fora consegue atrasá-la.
 */
export const LOGIN_THROTTLE = {
  WAIT_SECONDS_BY_FAILURE: [0, 0, 0, 0, 15, 30, 60, 120],
  /** Tempo sem erros que zera a contagem. Precisa ser maior que o teto da espera. */
  RESET_MS: 15 * 60 * 1000,
} as const;

export const LOGIN_THROTTLED_CODE = 'LOGIN_THROTTLED';
