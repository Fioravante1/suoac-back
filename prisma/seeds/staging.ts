import type { PrismaClient } from '../../src/generated/prisma/client';
import { type SeedContext, hashPassword } from './common';
import { seedStagingPassengers } from './staging-passengers';

export async function seedStaging(prisma: PrismaClient, context: SeedContext, password: string): Promise<void> {
  const { circuit, congregations } = context;

  const firstCongregation = congregations[0];

  if (!firstCongregation) {
    console.warn('No congregations found, skipping user seed');
    return;
  }

  // Todas as contas entram com a senha de `STAGING_SEED_PASSWORD` e troca obrigatória no primeiro acesso. Rodar de
  // novo redefine as contas do seed e encerra as sessões delas: é assim que uma senha publicada deixa de valer.
  // A senha nunca vai para o log.

  // --- Coordenador de Circuito ---
  const coordCircuitHash = await hashPassword(password);
  const coordCircuit = await prisma.user.upsert({
    where: { email: 'coordenador@suoac.dev' },
    update: {
      name: 'Coordenador de Circuito',
      passwordHash: coordCircuitHash,
      role: 'CIRCUIT_COORDINATOR',
      circuitId: circuit.id,
      congregationId: firstCongregation.id,
      mustChangePassword: true,
      sessionVersion: { increment: 1 },
    },
    create: {
      name: 'Coordenador de Circuito',
      email: 'coordenador@suoac.dev',
      passwordHash: coordCircuitHash,
      role: 'CIRCUIT_COORDINATOR',
      circuitId: circuit.id,
      congregationId: firstCongregation.id,
      mustChangePassword: true,
    },
  });
  await prisma.session.deleteMany({ where: { userId: coordCircuit.id } });
  console.log(`  User upserted: ${coordCircuit.name} (${coordCircuit.email})`);

  // --- Coordenador de Congregação para CADA congregação ---
  let congCoordCount = 0;

  for (const cong of congregations) {
    const email = `coord.${cong.code}@suoac.dev`;
    const name = `Coordenador - ${cong.name}`;
    const passwordHash = await hashPassword(password);

    const user = await prisma.user.upsert({
      where: { email },
      update: {
        name,
        passwordHash,
        role: 'CONGREGATION_COORDINATOR',
        circuitId: circuit.id,
        congregationId: cong.id,
        mustChangePassword: true,
        sessionVersion: { increment: 1 },
      },
      create: {
        name,
        email,
        passwordHash,
        role: 'CONGREGATION_COORDINATOR',
        circuitId: circuit.id,
        congregationId: cong.id,
        mustChangePassword: true,
      },
    });
    await prisma.session.deleteMany({ where: { userId: user.id } });
    console.log(`  User upserted: ${user.name} (${user.email})`);
    congCoordCount++;
  }

  console.log(`\nUsers seed completed: 1 circuit coordinator + ${congCoordCount} congregation coordinators`);

  // --- Passageiros para cada congregação ---
  console.log('\nSeeding passengers...');
  await seedStagingPassengers(prisma, context);
}
