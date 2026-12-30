import { normalizeEmail } from '../../src/common/validators/email.transform';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { type SeedContext, hashPassword } from './common';
import { requireEnv, requirePasswordEnv } from './seed-env';

export interface AdminCredentials {
  email: string;
  password: string;
}

/** `ADMIN_EMAIL` vem do ambiente e pode ter maiúsculas; o banco só aceita minúsculas. */
export function readAdminCredentials(): AdminCredentials {
  return {
    email: normalizeEmail(requireEnv('ADMIN_EMAIL').trim()),
    password: requirePasswordEnv('ADMIN_PASSWORD'),
  };
}

export async function seedProd(
  prisma: PrismaClient,
  context: SeedContext,
  { email, password }: AdminCredentials,
): Promise<void> {
  const { circuit, congregations } = context;

  const firstCongregation = congregations[0];
  if (!firstCongregation) {
    console.warn('No congregations found, skipping user seed');
    return;
  }

  // Conta que já existe fica como está. Regravar a senha desfaria a troca feita pela pessoa e devolveria a conta à
  // senha provisória; regravar o papel devolveria acesso a quem já o perdeu.
  const existingAdmin = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existingAdmin) {
    console.log(`  Admin already exists, left unchanged: ${email}`);
    return;
  }

  const admin = await prisma.user.create({
    data: {
      name: 'Coordenador de Circuito',
      email,
      passwordHash: await hashPassword(password),
      role: 'CIRCUIT_COORDINATOR',
      circuitId: circuit.id,
      congregationId: firstCongregation.id,
      mustChangePassword: true,
    },
  });
  console.log(`  Admin created: ${admin.name} (${admin.email}), password change required on first access`);

  console.log('\nProd seed completed: 1 admin created');
}
