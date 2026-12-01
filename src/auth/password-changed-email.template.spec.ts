import { buildPasswordChangedEmail } from './password-changed-email.template';

const TO = 'joao@example.com';
// 17:30 UTC = 14:30 em Brasília
const CHANGED_AT = new Date('2026-12-01T17:30:00.000Z');

describe('buildPasswordChangedEmail', () => {
  it('deve endereçar a mensagem ao destinatário e usar o assunto de segurança', () => {
    const message = buildPasswordChangedEmail(TO, 'João Silva', CHANGED_AT, true);

    expect(message.to).toBe(TO);
    expect(message.subject).toBe('Sua senha foi alterada — SUOAC');
  });

  it('deve informar data e hora no horário de Brasília nas duas versões do corpo', () => {
    const message = buildPasswordChangedEmail(TO, 'João Silva', CHANGED_AT, true);

    expect(message.text).toContain('01/12/2026');
    expect(message.text).toContain('14:30');
    expect(message.html).toContain('14:30');
  });

  it('deve dizer que os outros dispositivos foram desconectados quando as sessões foram revogadas', () => {
    const message = buildPasswordChangedEmail(TO, 'João Silva', CHANGED_AT, true);

    expect(message.text).toContain('Os outros dispositivos foram desconectados.');
    expect(message.html).toContain('Os outros dispositivos foram desconectados.');
  });

  it('deve dizer que os outros dispositivos continuam conectados quando as sessões foram mantidas', () => {
    const message = buildPasswordChangedEmail(TO, 'João Silva', CHANGED_AT, false);

    expect(message.text).toContain('Os outros dispositivos continuam conectados.');
  });

  it('deve orientar a redefinir a senha quando a troca não foi do destinatário', () => {
    const message = buildPasswordChangedEmail(TO, 'João Silva', CHANGED_AT, true);

    expect(message.text).toContain('Se não foi você');
  });

  it('deve escapar o nome para que ele não injete marcação no HTML', () => {
    const message = buildPasswordChangedEmail(TO, '<script>alert(1)</script>', CHANGED_AT, true);

    expect(message.html).not.toContain('<script>');
    expect(message.html).toContain('&lt;script&gt;');
  });
});
