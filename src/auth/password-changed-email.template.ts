import type { EmailMessage } from '../common/email/interfaces/email-message.interface';

const SUBJECT = 'Sua senha foi alterada — SUOAC';
const TIME_ZONE = 'America/Sao_Paulo';

/**
 * Aviso de segurança enviado depois da troca voluntária de senha. Não leva
 * link nem dado sensível: serve para quem não fez a troca perceber a invasão.
 */
export function buildPasswordChangedEmail(
  to: string,
  name: string,
  changedAt: Date,
  otherSessionsRevoked: boolean,
): EmailMessage {
  const when = formatDateTime(changedAt);
  const devices = otherSessionsRevoked
    ? 'Os outros dispositivos foram desconectados.'
    : 'Os outros dispositivos continuam conectados.';

  const text = [
    `Olá, ${name}.`,
    '',
    `A senha da sua conta no SUOAC foi alterada em ${when} (horário de Brasília).`,
    devices,
    '',
    'Se não foi você, redefina a senha agora pela opção "Esqueci minha senha" na tela de entrada e avise o seu coordenador.',
  ].join('\n');

  const html = [
    `<p>Olá, ${escapeHtml(name)}.</p>`,
    `<p>A senha da sua conta no SUOAC foi alterada em ${escapeHtml(when)} (horário de Brasília).</p>`,
    `<p>${devices}</p>`,
    '<p>Se não foi você, redefina a senha agora pela opção "Esqueci minha senha" na tela de entrada e avise o seu coordenador.</p>',
  ].join('');

  return { to, subject: SUBJECT, html, text };
}

function formatDateTime(value: Date): string {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: TIME_ZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(value);
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
