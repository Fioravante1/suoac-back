import { validateEnv } from './env.validation';

describe('validateEnv', () => {
  const validConfig = (): Record<string, unknown> => ({
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    PASSWORD_PEPPER: 'c'.repeat(32),
    ENCRYPTION_KEY: 'a'.repeat(64),
    RG_HASH_KEY: 'b'.repeat(64),
    FRONTEND_URL: 'http://localhost:3000',
  });

  it('deve retornar a config quando todos os secrets são válidos', () => {
    const config = validConfig();
    expect(validateEnv(config)).toBe(config);
  });

  it('deve lançar erro quando JWT_SECRET está ausente', () => {
    const config = validConfig();
    delete config['JWT_SECRET'];
    expect(() => validateEnv(config)).toThrow('JWT_SECRET é obrigatória');
  });

  it('deve lançar erro quando JWT_SECRET é mais curto que o mínimo', () => {
    const config = { ...validConfig(), JWT_SECRET: 'a'.repeat(31) };
    expect(() => validateEnv(config)).toThrow('JWT_SECRET deve ter no mínimo 32 caracteres');
  });

  it('deve lançar erro quando PASSWORD_PEPPER é fraco', () => {
    const config = { ...validConfig(), PASSWORD_PEPPER: 'curto' };
    expect(() => validateEnv(config)).toThrow('PASSWORD_PEPPER');
  });

  it('deve lançar erro quando ENCRYPTION_KEY não é hex de 64 caracteres', () => {
    const config = { ...validConfig(), ENCRYPTION_KEY: 'z'.repeat(64) };
    expect(() => validateEnv(config)).toThrow('ENCRYPTION_KEY');
  });

  it('deve lançar erro quando ENCRYPTION_KEY tem comprimento incorreto', () => {
    const config = { ...validConfig(), ENCRYPTION_KEY: 'ab'.repeat(10) };
    expect(() => validateEnv(config)).toThrow('ENCRYPTION_KEY');
  });

  it('deve lançar erro quando RG_HASH_KEY está ausente', () => {
    const config = validConfig();
    delete config['RG_HASH_KEY'];
    expect(() => validateEnv(config)).toThrow('RG_HASH_KEY deve ser uma string hexadecimal de 64 caracteres');
  });

  it('deve lançar erro quando RG_HASH_KEY não é hex', () => {
    const config = { ...validConfig(), RG_HASH_KEY: 'z'.repeat(64) };
    expect(() => validateEnv(config)).toThrow('RG_HASH_KEY deve ser uma string hexadecimal');
  });

  it('deve lançar erro quando RG_HASH_KEY tem comprimento incorreto', () => {
    const config = { ...validConfig(), RG_HASH_KEY: 'ab'.repeat(31) };
    expect(() => validateEnv(config)).toThrow('RG_HASH_KEY deve ser uma string hexadecimal');
  });

  it('deve lançar erro quando RG_HASH_KEY é igual à ENCRYPTION_KEY', () => {
    const config = { ...validConfig(), RG_HASH_KEY: 'a'.repeat(64) };
    expect(() => validateEnv(config)).toThrow('RG_HASH_KEY deve ser diferente de ENCRYPTION_KEY');
  });

  it('deve tratar maiúsculas e minúsculas como a mesma chave ao comparar', () => {
    const config = { ...validConfig(), RG_HASH_KEY: 'A'.repeat(64) };
    expect(() => validateEnv(config)).toThrow('RG_HASH_KEY deve ser diferente de ENCRYPTION_KEY');
  });

  it('deve acumular múltiplos erros na mensagem', () => {
    expect(() => validateEnv({})).toThrow(
      /JWT_SECRET[\s\S]*JWT_REFRESH_SECRET[\s\S]*PASSWORD_PEPPER[\s\S]*ENCRYPTION_KEY[\s\S]*RG_HASH_KEY/,
    );
  });

  it('deve lançar erro quando FRONTEND_URL está ausente', () => {
    const config = validConfig();
    delete config['FRONTEND_URL'];
    expect(() => validateEnv(config)).toThrow('FRONTEND_URL é obrigatória');
  });

  it('deve lançar erro quando FRONTEND_URL está em branco', () => {
    const config = { ...validConfig(), FRONTEND_URL: '   ' };
    expect(() => validateEnv(config)).toThrow('FRONTEND_URL é obrigatória');
  });

  it('não deve exigir credenciais do provedor de e-mail em desenvolvimento', () => {
    const config = { ...validConfig(), NODE_ENV: 'development' };
    expect(validateEnv(config)).toBe(config);
  });

  it('não deve exigir credenciais do provedor de e-mail em teste', () => {
    const config = { ...validConfig(), NODE_ENV: 'test' };
    expect(validateEnv(config)).toBe(config);
  });

  it('deve exigir RESEND_API_KEY e EMAIL_FROM em produção', () => {
    const config = { ...validConfig(), NODE_ENV: 'production' };
    expect(() => validateEnv(config)).toThrow(/RESEND_API_KEY[\s\S]*EMAIL_FROM/);
  });

  it('deve exigir credenciais do provedor de e-mail em staging', () => {
    const config = { ...validConfig(), NODE_ENV: 'staging' };
    expect(() => validateEnv(config)).toThrow('RESEND_API_KEY é obrigatória');
  });

  it('deve aceitar produção quando o provedor de e-mail está configurado', () => {
    const config = {
      ...validConfig(),
      NODE_ENV: 'production',
      RESEND_API_KEY: 're_fake_key',
      EMAIL_FROM: 'SUOAC <nao-responda@suoac.example.com>',
    };
    expect(validateEnv(config)).toBe(config);
  });

  it('deve aceitar BFF_SECRET ausente ou com 32+ caracteres e recusar valor curto', () => {
    expect(validateEnv(validConfig())).toBeDefined();
    expect(validateEnv({ ...validConfig(), BFF_SECRET: 'd'.repeat(32) })).toBeDefined();
    expect(() => validateEnv({ ...validConfig(), BFF_SECRET: 'd'.repeat(31) })).toThrow(
      'BFF_SECRET deve ter no mínimo 32 caracteres',
    );
  });
});
