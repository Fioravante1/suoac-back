/**
 * SUC-184: remove os valores pessoais dos registros antigos de `audit_logs` (nome, celular, e-mail, RG,
 * observações, motivo e descrição). Quem fez, o que fez, quando e os nomes dos campos continuam.
 *
 * NUNCA roda sozinho: não é migration, job nem parte do deploy. A remoção não tem volta. Em staging e
 * produção, só com autorização do usuário e pelo roteiro de intervenção manual de
 * `.claude/rules/prisma-e-banco.md` (branch de backup, simulação, gravação, conferência, card).
 *
 * Rode depois de a versão com o `AuditRecorder` estar no ar: a anterior ainda grava valores pessoais.
 *
 * Uso (carrega .env, .env.test, .env.staging ou .env.production pelo NODE_ENV):
 *   NODE_ENV=staging npx ts-node scripts/remove-audit-personal-data.ts                              # simula
 *   NODE_ENV=staging npx ts-node scripts/remove-audit-personal-data.ts --apply --confirm=staging    # grava
 *
 * Pode ser repetido: registro já limpo não é tocado. Depois de gravar, a simulação tem de dar zero.
 * Conecta por DIRECT_URL ?? DATABASE_URL (sem o pooler do Neon). Só imprime contagens.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { config } from 'dotenv';
import { parseRemovalMode, removeAuditPersonalData } from '../src/audit-log/audit-personal-data-removal';
import { PrismaClient } from '../src/generated/prisma/client';

const ENV_FILE_MAP: Record<string, string> = {
  development: '.env',
  test: '.env.test',
  staging: '.env.staging',
  production: '.env.production',
};

async function main(): Promise<void> {
  const environment = process.env.NODE_ENV ?? 'development';
  const envFile = ENV_FILE_MAP[environment];

  if (!envFile) {
    throw new Error(`NODE_ENV inválido: "${environment}". Valores aceitos: ${Object.keys(ENV_FILE_MAP).join(', ')}`);
  }

  const mode = parseRemovalMode(process.argv.slice(2), environment);
  config({ path: envFile, quiet: true });

  const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DIRECT_URL/DATABASE_URL ausente — confira o arquivo .env carregado.');
  }

  const prisma = new PrismaClient({ adapter: new PrismaPg(connectionString) });

  try {
    console.info(`Ambiente: ${environment} | Modo: ${mode}`);
    const result = await removeAuditPersonalData(prisma, mode);

    console.info(`Registros lidos: ${result.scanned}`);
    console.info(`Com valor pessoal: ${result.affected}`);
    for (const [entity, count] of Object.entries(result.affectedByEntity)) {
      console.info(`  ${entity}: ${count}`);
    }
    console.info(mode === 'apply' ? `Gravados: ${result.affected}` : 'Simulação: nenhuma alteração foi gravada.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  // Só o nome do erro do Prisma: a mensagem dele pode repetir o conteúdo do registro.
  const isPrismaError = error instanceof Error && error.name.startsWith('Prisma');
  console.error(
    isPrismaError || !(error instanceof Error) ? `Falha no banco: ${String((error as Error)?.name)}` : error.message,
  );
  process.exit(1);
});
