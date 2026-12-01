/**
 * Limite de erros de senha atual na troca voluntária (SUC-125): 5 erros numa
 * janela deslizante de 15 minutos bloqueiam novas tentativas do usuário.
 */
export const PASSWORD_CHANGE = {
  MAX_ATTEMPTS: 5,
  WINDOW_MS: 15 * 60 * 1000,
  /** Idade a partir da qual um erro deixa de ter valor e é purgado. */
  RETENTION_MS: 24 * 60 * 60 * 1000,
} as const;
