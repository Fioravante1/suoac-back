import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { seedStagingTestUsers } from './staging-test-users';

jest.mock('argon2', () => ({ argon2id: 2, hash: jest.fn().mockResolvedValue('hash-de-teste') }));

const VALID_PASSWORD = 'Valor-De-Teste-1';

describe('seedStagingTestUsers', () => {
  const originalEnv = process.env;
  let prisma: DeepMockProxy<PrismaClient>;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    prisma = mockDeep<PrismaClient>();
    prisma.circuit.findFirst.mockResolvedValue({ id: 'circuit-1', name: 'SP-019 A' } as never);
    prisma.congregation.findMany.mockResolvedValue([{ id: 'congregation-1', name: 'Centro' }] as never);
    prisma.user.upsert.mockResolvedValue({ id: 'user-1' } as never);
    process.env = { PASSWORD_PEPPER: 'pepper-de-teste', STAGING_SEED_PASSWORD: VALID_PASSWORD };
    logSpy = jest.spyOn(console, 'log').mockImplementation();
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  it.each(['STAGING_SEED_PASSWORD', 'PASSWORD_PEPPER'])('deve falhar sem gravar quando falta %s', async (name) => {
    delete process.env[name];

    await expect(seedStagingTestUsers(prisma, 'staging')).rejects.toThrow(name);
    expect(prisma.user.upsert).not.toHaveBeenCalled();
  });

  it.each(['production', 'development', undefined])('deve recusar o ambiente %s sem gravar', async (env) => {
    await expect(seedStagingTestUsers(prisma, env)).rejects.toThrow('NODE_ENV=staging');
    expect(prisma.user.upsert).not.toHaveBeenCalled();
  });

  it('deve exigir a troca da senha, encerrar as sessões e não registrar a senha', async () => {
    await seedStagingTestUsers(prisma, 'staging');

    expect(prisma.user.upsert).toHaveBeenCalledTimes(3);
    prisma.user.upsert.mock.calls.forEach(([{ create, update }]) => {
      expect(create).toMatchObject({ passwordHash: 'hash-de-teste', mustChangePassword: true });
      expect(update).toMatchObject({ passwordHash: 'hash-de-teste', sessionVersion: { increment: 1 } });
    });
    expect(prisma.session.deleteMany).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain(VALID_PASSWORD);
  });
});
