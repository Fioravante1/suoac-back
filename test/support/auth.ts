import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import request from 'supertest';
import type { AuthResponse } from '../../src/auth/interfaces/auth-response.interface';
import type { HashingService } from '../../src/common/hashing/hashing.service';
import type { PrismaClient, User } from '../../src/generated/prisma/client';
import type { UserRole } from '../../src/generated/prisma/enums';

export interface CreateTestUserInput {
  circuitId: string;
  congregationId?: string | null;
  email: string;
  name?: string;
  password: string;
  role: UserRole;
  mustChangePassword?: boolean;
  isActive?: boolean;
}

export async function createTestUser(
  prisma: PrismaClient,
  hashing: HashingService,
  input: CreateTestUserInput,
): Promise<User> {
  const passwordHash = await hashing.hash(input.password);

  return prisma.user.create({
    data: {
      name: input.name ?? 'Usuário de Teste',
      email: input.email.toLowerCase(),
      passwordHash,
      role: input.role,
      circuitId: input.circuitId,
      congregationId: input.congregationId ?? null,
      mustChangePassword: input.mustChangePassword ?? false,
      isActive: input.isActive ?? true,
    },
  });
}

export async function loginAs(
  app: NestFastifyApplication,
  email: string,
  password: string,
  rememberMe = false,
): Promise<AuthResponse> {
  const response = await request(app.getHttpServer())
    .post('/auth/login')
    .send({ email, password, rememberMe })
    .expect(200);

  return response.body as AuthResponse;
}
