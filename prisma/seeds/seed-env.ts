import {
  PASSWORD_COMPLEXITY_REGEX,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../../src/common/validators/password.constants';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** Lê uma variável obrigatória. Vazia ou só com espaços conta como ausente; a mensagem nunca traz o valor. */
export function requireEnv(name: string): string {
  const value = process.env[name];

  if (!value?.trim()) {
    throw new Error(`Variável de ambiente ${name} é obrigatória para este seed e não foi definida.`);
  }

  return value;
}

/**
 * Lê do ambiente a senha de uma conta de ambiente real. Não existe valor reserva: o repositório é público, e uma
 * senha escrita aqui seria conhecida por qualquer pessoa. Aplica a mesma política das telas que definem senha.
 */
export function requirePasswordEnv(name: string): string {
  const password = requireEnv(name);
  const hasValidLength = password.length >= PASSWORD_MIN_LENGTH && password.length <= PASSWORD_MAX_LENGTH;

  if (!hasValidLength || !PASSWORD_COMPLEXITY_REGEX.test(password)) {
    throw new Error(
      `${name} deve ter de ${PASSWORD_MIN_LENGTH} a ${PASSWORD_MAX_LENGTH} caracteres, com letra maiúscula, ` +
        'letra minúscula, número e símbolo.',
    );
  }

  return password;
}

/** Banco em que o seed escreve, com a mesma prioridade do `prisma.config.ts`. */
export function resolveSeedDatabaseUrl(): string {
  return process.env.DIRECT_URL ?? requireEnv('DATABASE_URL');
}

function isLocalDatabase(databaseUrl: string): boolean {
  if (!URL.canParse(databaseUrl)) {
    return false;
  }

  const { hostname, searchParams } = new URL(databaseUrl);

  // O driver `pg` aceita `?host=`, que troca o servidor informado antes da barra.
  return LOCAL_HOSTS.includes(hostname) && !searchParams.has('host');
}

/**
 * Trava do seed de desenvolvimento, o único com senha escrita no código: ele só roda contra banco nesta máquina.
 * Sem isso, um `NODE_ENV` esquecido criaria contas de senha pública num banco remoto.
 */
export function assertLocalDatabase(databaseUrl: string): void {
  if (isLocalDatabase(databaseUrl)) {
    return;
  }

  throw new Error(
    'O seed de desenvolvimento só roda contra banco local (localhost ou 127.0.0.1). ' +
      'Para ambiente remoto, defina NODE_ENV como staging ou production.',
  );
}
