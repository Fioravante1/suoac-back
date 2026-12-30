const REDACTED = '[REDACTED]';

/** Tudo o que vem depois de `/invitations/`: o token e, nas rotas de ação, o nome da ação. */
const INVITATION_PATH = /^(.*?\/invitations)\/+(.+)$/is;
const INVITATION_ACTION = /\/(acceptances|declines|renewal-requests)\/*$/i;

/** Os tokens do projeto são hexadecimais longos e sem hífen; um UUID não casa. */
const TOKEN_SHAPE = /[0-9a-f]{32,}/gi;

/**
 * Escape de JSON, token no caminho do convite ou e-mail. O escape entra na busca só para ser consumido inteiro: sem isso,
 * em `\nana@exemplo.com` o `n` faria parte do e-mail, e a troca deixaria uma barra solta e um JSON inválido.
 */
const SENSITIVE_TEXT =
  /\\u[0-9a-f]{4}|\\.|(?<=\/invitations\/+)[0-9a-f]{32,}|[\p{L}\p{N}._%+'-]{1,64}(?:@|%40)(?:[\p{L}\p{N}-]{1,63}\.)+\p{L}[\p{L}\p{N}-]+/giu;

/** Desfaz a codificação de caracteres ASCII, sem lançar com sequência inválida como o `decodeURIComponent`. */
function decodeAscii(path: string): string {
  return path.replace(/%[0-7][0-9a-f]/gi, (encoded) => String.fromCharCode(parseInt(encoded.slice(1), 16)));
}

function redactPath(path: string): string {
  const [, prefix, rest] = INVITATION_PATH.exec(path) ?? [];

  if (prefix === undefined || rest === undefined) {
    return path.replace(TOKEN_SHAPE, REDACTED);
  }

  const action = INVITATION_ACTION.exec(rest)?.[1];

  return `${prefix.replace(TOKEN_SHAPE, REDACTED)}/${REDACTED}${action ? `/${action}` : ''}`;
}

/**
 * URL da requisição como ela pode ir ao log: sem a query string, onde as buscas levam nome e RG, e sem o token que as
 * rotas de convite recebem no caminho.
 *
 * O roteador aceita o caminho codificado (`/%69nvitations/...`), por isso a comparação é feita sobre o texto decodificado.
 * Caminho sem nada a esconder sai como chegou.
 */
export function redactRequestUrl(url: string): string {
  const [path = ''] = url.split('?');
  const decoded = decodeAscii(path);
  const [decodedPath = ''] = decoded.split('?');
  const redacted = redactPath(decodedPath);

  return redacted === decoded ? path : redacted;
}

/**
 * Última barreira antes da saída: mascara e-mail e token de convite na linha já serializada, inclusive dentro de mensagem
 * e de pilha de erro (o Prisma e o provedor de e-mail citam os dados que recusaram), que a redaction por caminho não vê.
 *
 * Não substitui escrever a mensagem sem o dado.
 */
export function redactLogLine(line: string): string {
  return line.replace(SENSITIVE_TEXT, (match) => (match.startsWith('\\') ? match : REDACTED));
}
