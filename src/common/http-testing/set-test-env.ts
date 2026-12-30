/**
 * Ambiente mínimo para compilar o `AppModule` num teste sem banco. Importe **antes** do `AppModule`: a
 * validação das variáveis roda quando o módulo é carregado. São valores descartáveis, e a porta 1 do
 * endereço do banco garante que nenhum teste se conecta a um banco de verdade.
 */
Object.assign(process.env, {
  DATABASE_URL: 'postgresql://sem-banco@127.0.0.1:1/suoac_test',
  JWT_SECRET: 'segredo-descartavel-apenas-para-teste-0001',
  JWT_REFRESH_SECRET: 'segredo-descartavel-apenas-para-teste-0002',
  PASSWORD_PEPPER: 'segredo-descartavel-apenas-para-teste-0003',
  ENCRYPTION_KEY: '0'.repeat(64),
  RG_HASH_KEY: '1'.repeat(64),
  FRONTEND_URL: 'http://localhost:3000',
  LOG_LEVEL: 'silent',
});
