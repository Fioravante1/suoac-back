import type { UserResponse } from '../../users/interfaces/user-response.interface';

export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  /** `true` quando o login marcou "manter conectado"; o BFF usa para decidir a persistência do cookie. */
  extendedSession: boolean;
  /** Tempo de vida do refresh token em segundos, para o BFF gravar o `maxAge` do cookie. */
  refreshExpiresIn: number;
  user: UserResponse;
}

export interface ChangePasswordResponse extends AuthResponse {
  /** Outras sessões ativas encerradas pela troca; `0` quando `revokeOtherSessions` foi `false`. */
  revokedSessionsCount: number;
  /** Momento gravado em `User.passwordChangedAt`. */
  changedAt: Date;
}

export interface PasswordChangeContextResponse {
  /** `null` em contas anteriores ao registro da troca de senha. */
  passwordChangedAt: Date | null;
  /** Sessões ativas do usuário além da atual. */
  otherActiveSessionsCount: number;
  /** Último uso entre as outras sessões ativas; `null` quando não há nenhuma. */
  lastOtherSessionAt: Date | null;
  /** Fim do bloqueio por erros de senha atual; `null` quando liberado. */
  lockedUntil: Date | null;
  /** Tentativas que ainda cabem na janela de 15 minutos, de 0 a 5. */
  remainingAttempts: number;
}
