import { redactLogLine, redactRequestUrl } from './log-redaction.util';

const TOKEN = 'a1b2c3d4'.repeat(8);
const USER_ID = '0b6f1c1e-7f0a-4b52-9c53-0a4f5f0e6f11';

describe('redactRequestUrl', () => {
  it.each([
    [`/invitations/${TOKEN}`, '/invitations/[REDACTED]'],
    [`/invitations/${TOKEN}/`, '/invitations/[REDACTED]'],
    [`/invitations/${TOKEN}?from=email`, '/invitations/[REDACTED]'],
    [`/invitations/${TOKEN}%3Ffrom=email`, '/invitations/[REDACTED]'],
    [`/invitations/${TOKEN}/acceptances`, '/invitations/[REDACTED]/acceptances'],
    [`/invitations/${TOKEN}/declines/`, '/invitations/[REDACTED]/declines'],
    [`/invitations/${TOKEN}/renewal-requests?x=1`, '/invitations/[REDACTED]/renewal-requests'],
    [`/invitations/${TOKEN}/rota-inexistente`, '/invitations/[REDACTED]'],
    [`/INVITATIONS/${TOKEN.toUpperCase()}/Acceptances`, '/INVITATIONS/[REDACTED]/Acceptances'],
    [`//invitations//${TOKEN}`, '//invitations/[REDACTED]'],
    [`/%69nvitations/${TOKEN}`, '/invitations/[REDACTED]'],
    [`/invitations%2F${TOKEN}%2Facceptances`, '/invitations/[REDACTED]/acceptances'],
    [`/invitations/%61${TOKEN.slice(1)}`, '/invitations/[REDACTED]'],
    ['/invitations/token-curto', '/invitations/[REDACTED]'],
    ['/invitations/%E0%A4%A', '/invitations/[REDACTED]'],
    [`/outra-rota/${TOKEN}`, '/outra-rota/[REDACTED]'],
  ])('deve esconder o token em %s', (url, expected) => {
    expect(redactRequestUrl(url)).toBe(expected);
  });

  it.each([
    ['/', '/'],
    ['/invitations', '/invitations'],
    ['/congregations/c1/team/assistant/invitation/resend', '/congregations/c1/team/assistant/invitation/resend'],
    [`/users/${USER_ID}`, `/users/${USER_ID}`],
    ['/passengers?q=Ana', '/passengers'],
    ['/busca/S%C3%A3o%20Paulo', '/busca/S%C3%A3o%20Paulo'],
  ])('deve manter legível o caminho de %s', (url, expected) => {
    expect(redactRequestUrl(url)).toBe(expected);
  });
});

describe('redactLogLine', () => {
  it.each([
    'ana@exemplo.com',
    'Ana.Souza+suoac@mail.exemplo.com.br',
    'joão@exemplo.com',
    'ana%40exemplo.com',
    "d'avila@exemplo.com",
  ])('deve esconder o e-mail %s', (email) => {
    const line = JSON.stringify({ msg: `Falha para "${email}" no envio` });

    expect(JSON.parse(redactLogLine(line))).toEqual({ msg: 'Falha para "[REDACTED]" no envio' });
  });

  it('deve manter o JSON válido quando o e-mail vem logo depois de um caractere escapado', () => {
    const line = JSON.stringify({ stack: 'Error:\nana@exemplo.com\u0001bia@exemplo.com\\caio@exemplo.com' });

    expect(JSON.parse(redactLogLine(line))).toEqual({ stack: 'Error:\n[REDACTED]\u0001[REDACTED]\\[REDACTED]' });
  });

  it('deve esconder o token do caminho do convite citado numa mensagem', () => {
    expect(redactLogLine(`{"msg":"Cannot GET /invitations/${TOKEN}/x"}`)).toBe(
      '{"msg":"Cannot GET /invitations/[REDACTED]/x"}',
    );
  });

  it('não deve mexer em pilha de erro, id nem versão de pacote', () => {
    const line = JSON.stringify({
      entityId: USER_ID,
      stack:
        'at run (/app/dist/invitations/invitations.service.js:10:5)\n at /app/node_modules/@nestjs/core/router.js:1',
      pkg: 'prisma@7.2.0',
    });

    expect(redactLogLine(line)).toBe(line);
  });
});
