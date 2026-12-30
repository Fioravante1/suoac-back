import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { runSeed } from './run-seed';

jest.mock('argon2', () => ({ argon2id: 2, hash: jest.fn().mockResolvedValue('hash-de-teste') }));
jest.mock('./staging-passengers', () => ({ seedStagingPassengers: jest.fn() }));

const LOCAL_DATABASE_URL = 'postgresql://user:pass@127.0.0.1:5432/banco';
const REMOTE_DATABASE_URL = 'postgresql://user:pass@banco.example.com/banco';
const VALID_PASSWORD = 'Valor-De-Teste-1';

describe('runSeed', () => {
  const originalEnv = process.env;
  let prisma: DeepMockProxy<PrismaClient>;

  beforeEach(() => {
    prisma = mockDeep<PrismaClient>();
    prisma.circuit.upsert.mockResolvedValue({ id: 'circuit-1', name: 'SP-019 A' } as never);
    prisma.congregation.upsert.mockImplementation((({ create }: { create: { code: string; name: string } }) =>
      Promise.resolve({ id: `congregation-${create.code}`, code: create.code, name: create.name })) as never);
    prisma.user.upsert.mockResolvedValue({ id: 'user-1', name: 'Nome', email: 'conta@example.com' } as never);
    prisma.user.create.mockResolvedValue({ id: 'user-1', name: 'Nome', email: 'conta@example.com' } as never);
    prisma.user.findUnique.mockResolvedValue(null);

    process.env = {
      PATH: originalEnv.PATH,
      PASSWORD_PEPPER: 'pepper-de-teste',
      ENCRYPTION_KEY: 'a'.repeat(64),
      RG_HASH_KEY: 'b'.repeat(64),
      ADMIN_EMAIL: 'Admin@Example.com',
      ADMIN_PASSWORD: VALID_PASSWORD,
      STAGING_SEED_PASSWORD: VALID_PASSWORD,
    };
    jest.spyOn(console, 'log').mockImplementation();
    jest.spyOn(console, 'warn').mockImplementation();
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  function expectNothingWritten(): void {
    expect(prisma.circuit.upsert).not.toHaveBeenCalled();
    expect(prisma.congregation.upsert).not.toHaveBeenCalled();
    expect(prisma.user.upsert).not.toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
  }

  const requiredVariables = [
    ['production', 'ADMIN_EMAIL'],
    ['production', 'ADMIN_PASSWORD'],
    ['production', 'PASSWORD_PEPPER'],
    ['staging', 'STAGING_SEED_PASSWORD'],
    ['staging', 'PASSWORD_PEPPER'],
    ['staging', 'ENCRYPTION_KEY'],
    ['staging', 'RG_HASH_KEY'],
  ] as const;

  it.each(requiredVariables)('deve falhar em %s sem %s, antes de gravar', async (env, name) => {
    delete process.env[name];

    await expect(runSeed(prisma, env, REMOTE_DATABASE_URL)).rejects.toThrow(name);
    expectNothingWritten();
  });

  it.each(requiredVariables)('deve tratar como ausente, em %s, %s vazia ou só com espaços', async (env, name) => {
    process.env[name] = '';
    await expect(runSeed(prisma, env, REMOTE_DATABASE_URL)).rejects.toThrow(name);

    process.env[name] = '   ';
    await expect(runSeed(prisma, env, REMOTE_DATABASE_URL)).rejects.toThrow(name);
    expectNothingWritten();
  });

  it.each([
    ['production', 'ADMIN_PASSWORD'],
    ['staging', 'STAGING_SEED_PASSWORD'],
  ])('deve recusar em %s senha fora da política, sem repetir o valor', async (env, name) => {
    process.env[name] = 'valor-fraco';

    const error = await runSeed(prisma, env, REMOTE_DATABASE_URL).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(name);
    expect((error as Error).message).not.toContain('valor-fraco');
    expectNothingWritten();
  });

  it('deve criar o administrador de produção com troca de senha obrigatória', async () => {
    await runSeed(prisma, 'production', REMOTE_DATABASE_URL);

    expect(prisma.user.create).toHaveBeenCalledTimes(1);
    const [args] = prisma.user.create.mock.calls[0] ?? [];
    expect(args?.data).toMatchObject({
      email: 'admin@example.com',
      passwordHash: 'hash-de-teste',
      role: 'CIRCUIT_COORDINATOR',
      mustChangePassword: true,
    });
  });

  it('deve deixar intacto o administrador que já existe', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1' } as never);

    await runSeed(prisma, 'production', REMOTE_DATABASE_URL);

    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.user.upsert).not.toHaveBeenCalled();
  });

  it('deve redefinir as contas de staging e encerrar as sessões delas, sem registrar a senha', async () => {
    await runSeed(prisma, 'staging', REMOTE_DATABASE_URL);

    expect(prisma.user.upsert).toHaveBeenCalled();
    prisma.user.upsert.mock.calls.forEach(([args]) => {
      expect(args.create).toMatchObject({ mustChangePassword: true });
      expect(args.update).toMatchObject({ mustChangePassword: true, sessionVersion: { increment: 1 } });
    });
    expect(prisma.session.deleteMany).toHaveBeenCalledTimes(prisma.user.upsert.mock.calls.length);
    expect(JSON.stringify(jest.mocked(console.log).mock.calls)).not.toContain(VALID_PASSWORD);
  });

  it.each([
    ['banco remoto', REMOTE_DATABASE_URL],
    ['host trocado por parâmetro', `${LOCAL_DATABASE_URL}?host=banco.example.com`],
    ['host que só começa como local', 'postgresql://user:pass@localhost.example.com/banco'],
    ['URL inválida', 'não é uma URL'],
  ])('deve recusar o seed de desenvolvimento com %s', async (_case, databaseUrl) => {
    await expect(runSeed(prisma, 'development', databaseUrl)).rejects.toThrow('banco local');
    await expect(runSeed(prisma, 'test', databaseUrl)).rejects.toThrow('banco local');
    expectNothingWritten();
  });

  it('deve rodar o seed de desenvolvimento em banco local sem pedir variáveis de senha', async () => {
    delete process.env.ADMIN_PASSWORD;
    delete process.env.STAGING_SEED_PASSWORD;
    process.env.NODE_ENV = 'development';

    await runSeed(prisma, 'development', LOCAL_DATABASE_URL);

    expect(prisma.user.upsert).toHaveBeenCalledTimes(4);
  });

  it('deve recusar um NODE_ENV desconhecido', async () => {
    await expect(runSeed(prisma, 'prod', LOCAL_DATABASE_URL)).rejects.toThrow('NODE_ENV inválido');
    expectNothingWritten();
  });
});
