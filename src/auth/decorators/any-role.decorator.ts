import { SetMetadata } from '@nestjs/common';

export const ANY_ROLE_KEY = 'anyRole';

/**
 * Declara que a rota é mesmo dos quatro papéis, com sessão. É uma decisão de acesso, com motivo
 * registrado no PR: não serve para calar o teste que recusa rota sem política.
 */
export const AnyRole = (): ReturnType<typeof SetMetadata> => SetMetadata(ANY_ROLE_KEY, true);
