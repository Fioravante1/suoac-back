import type { PrismaClient } from '../../src/generated/prisma/client';
import { hashPassword } from './common';
import { requireEnv, requirePasswordEnv } from './seed-env';

interface TestUser {
  email: string;
  name: string;
  role: 'CONGREGATION_COORDINATOR' | 'CIRCUIT_ASSISTANT';
  congregationIndex: number;
}

const TEST_USERS: TestUser[] = [
  {
    email: 'teste.troca1@suoac.dev',
    name: 'Teste Troca 1 (Congregação)',
    role: 'CONGREGATION_COORDINATOR',
    congregationIndex: 0,
  },
  {
    email: 'teste.troca2@suoac.dev',
    name: 'Teste Troca 2 (Congregação)',
    role: 'CONGREGATION_COORDINATOR',
    congregationIndex: 1,
  },
  {
    email: 'teste.troca3@suoac.dev',
    name: 'Teste Troca 3 (Auxiliar de Circuito)',
    role: 'CIRCUIT_ASSISTANT',
    congregationIndex: 0,
  },
];

/** Lê a senha provisória e recusa qualquer ambiente que não seja staging: as contas de teste não podem ir a produção. */
function readStagingPassword(env: string | undefined): string {
  if (env !== 'staging') {
    throw new Error('Os usuários de teste só podem ser criados com NODE_ENV=staging.');
  }

  requireEnv('PASSWORD_PEPPER');
  return requirePasswordEnv('STAGING_SEED_PASSWORD');
}

/**
 * Cria as contas de teste do primeiro acesso, com a senha de `STAGING_SEED_PASSWORD` e troca obrigatória. Rodar de
 * novo redefine a senha dessas contas e encerra as sessões delas. A senha nunca vai para o log.
 */
export async function seedStagingTestUsers(prisma: PrismaClient, env: string | undefined): Promise<void> {
  const password = readStagingPassword(env);
  const circuit =
    (await prisma.circuit.findFirst({ where: { name: 'SP-019 A' } })) ?? (await prisma.circuit.findFirst());

  if (!circuit) {
    throw new Error('Nenhum circuito encontrado no banco de staging.');
  }

  const congregations = await prisma.congregation.findMany({
    where: { circuitId: circuit.id, isActive: true },
    orderBy: { name: 'asc' },
  });
  const [firstCongregation] = congregations;

  if (!firstCongregation) {
    throw new Error('Nenhuma congregação ativa encontrada para o circuito.');
  }

  console.log(`Circuito alvo: ${circuit.name} (${circuit.id})\n`);

  for (const { email, name, role, congregationIndex } of TEST_USERS) {
    const congregation = congregations[congregationIndex] ?? firstCongregation;
    const data = {
      name,
      role,
      passwordHash: await hashPassword(password),
      circuitId: circuit.id,
      congregationId: congregation.id,
      mustChangePassword: true,
    };

    const user = await prisma.user.upsert({
      where: { email },
      update: { ...data, sessionVersion: { increment: 1 } },
      create: { ...data, email },
    });
    await prisma.session.deleteMany({ where: { userId: user.id } });

    console.log(`  ✓ ${email} | role=${role} | congregação=${congregation.name}`);
  }

  console.log(`\n${TEST_USERS.length} usuários de teste criados/atualizados (mustChangePassword=true).`);
}
