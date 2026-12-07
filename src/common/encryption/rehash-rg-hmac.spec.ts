import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'crypto';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import type { PrismaClient } from '../../generated/prisma/client';
import { EncryptionService } from './encryption.service';
import {
  RehashCollisionError,
  RehashDecryptionError,
  RehashVerificationError,
  parseRehashMode,
  rehashPassengersRg,
} from './rehash-rg-hmac';

const randomKey = (): string => randomBytes(32).toString('hex');

function buildEncryption(): EncryptionService {
  return new EncryptionService(new ConfigService({ ENCRYPTION_KEY: randomKey(), RG_HASH_KEY: randomKey() }));
}

const legacyHash = (rg: string): string => createHash('sha256').update(rg).digest('hex');

describe('rehashPassengersRg', () => {
  let prisma: DeepMockProxy<PrismaClient>;
  let encryption: EncryptionService;

  interface RowOverrides {
    id: string;
    congregationId?: string;
    rg: string;
    rgHash?: string;
    rgEncrypted?: string;
  }

  interface PassengerRow {
    id: string;
    congregationId: string;
    rgEncrypted: string;
    rgHash: string;
  }

  // Passageiro "antigo": índice SHA-256 puro, a menos que o teste diga outra coisa.
  const buildRow = ({ id, congregationId = 'cong-1', rg, rgHash, rgEncrypted }: RowOverrides): PassengerRow => ({
    id,
    congregationId,
    rgEncrypted: rgEncrypted ?? encryption.encrypt(rg),
    rgHash: rgHash ?? legacyHash(rg),
  });

  const givenPassengers = (rows: PassengerRow[]): void => {
    prisma.passenger.findMany.mockResolvedValue(rows as never);
  };

  beforeEach(() => {
    prisma = mockDeep<PrismaClient>();
    encryption = buildEncryption();
    prisma.$transaction.mockImplementation(((callback: (tx: unknown) => Promise<unknown>) =>
      callback(prisma)) as never);
    prisma.$executeRaw.mockImplementation(((_strings: TemplateStringsArray, ids: string[]) =>
      Promise.resolve(ids.length)) as never);
  });

  it('apply: deve gravar o HMAC dos passageiros com índice antigo, em uma transação', async () => {
    givenPassengers([buildRow({ id: 'p1', rg: '111' }), buildRow({ id: 'p2', congregationId: 'cong-2', rg: '111' })]);

    const result = await rehashPassengersRg(prisma, encryption, 'apply');

    expect(result).toEqual({ mode: 'apply', total: 2, alreadyCurrent: 0, outdated: 2 });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 60_000, maxWait: 15_000 });
  });

  it('apply: deve enviar ao banco os ids e os mesmos hashes que o EncryptionService calcula', async () => {
    givenPassengers([buildRow({ id: 'p1', rg: '111' }), buildRow({ id: 'p2', rg: '222' })]);

    await rehashPassengersRg(prisma, encryption, 'apply');

    const [, ids, hashes] = prisma.$executeRaw.mock.calls[0] as unknown as [unknown, string[], string[]];
    expect(ids).toEqual(['p1', 'p2']);
    expect(hashes).toEqual([encryption.hash('111'), encryption.hash('222')]);
  });

  it('apply: deve atualizar em lotes, não um passageiro por vez', async () => {
    const rows = Array.from({ length: 2500 }, (_, index) => buildRow({ id: `p${index}`, rg: `rg-${index}` }));
    givenPassengers(rows);

    const result = await rehashPassengersRg(prisma, encryption, 'apply');

    expect(result.outdated).toBe(2500);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
  });

  it('apply: deve ser idempotente e pular quem já tem o HMAC', async () => {
    givenPassengers([
      buildRow({ id: 'p1', rg: '111', rgHash: encryption.hash('111') }),
      buildRow({ id: 'p2', rg: '222' }),
    ]);

    const result = await rehashPassengersRg(prisma, encryption, 'apply');

    expect(result).toEqual({ mode: 'apply', total: 2, alreadyCurrent: 1, outdated: 1 });
    const [, ids] = prisma.$executeRaw.mock.calls[0] as unknown as [unknown, string[]];
    expect(ids).toEqual(['p2']);
  });

  it('apply: não deve gravar nada quando todos já estão atualizados', async () => {
    givenPassengers([buildRow({ id: 'p1', rg: '111', rgHash: encryption.hash('111') })]);

    const result = await rehashPassengersRg(prisma, encryption, 'apply');

    expect(result.outdated).toBe(0);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('dry-run: deve contar o que mudaria sem gravar nem abrir transação', async () => {
    givenPassengers([buildRow({ id: 'p1', rg: '111' }), buildRow({ id: 'p2', rg: '222' })]);

    const result = await rehashPassengersRg(prisma, encryption, 'dry-run');

    expect(result).toEqual({ mode: 'dry-run', total: 2, alreadyCurrent: 0, outdated: 2 });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('verify: deve passar quando todos os índices conferem', async () => {
    givenPassengers([buildRow({ id: 'p1', rg: '111', rgHash: encryption.hash('111') })]);

    const result = await rehashPassengersRg(prisma, encryption, 'verify');

    expect(result).toEqual({ mode: 'verify', total: 1, alreadyCurrent: 1, outdated: 0 });
  });

  it('verify: deve lançar RehashVerificationError quando algum índice diverge', async () => {
    givenPassengers([
      buildRow({ id: 'p1', rg: '111', rgHash: encryption.hash('111') }),
      buildRow({ id: 'p2', rg: '222' }),
    ]);

    await expect(rehashPassengersRg(prisma, encryption, 'verify')).rejects.toThrow(RehashVerificationError);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('deve lançar RehashCollisionError com todos os pares: registro antigo e registro já com HMAC, mesmo RG e congregação', async () => {
    givenPassengers([
      buildRow({ id: 'p1', rg: '111' }), // SHA-256 antigo
      buildRow({ id: 'p2', rg: '111', rgHash: encryption.hash('111') }), // já HMAC
      buildRow({ id: 'p3', rg: '222' }),
      buildRow({ id: 'p4', rg: '222', rgHash: encryption.hash('222') }),
    ]);

    const error = await rehashPassengersRg(prisma, encryption, 'apply').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RehashCollisionError);
    expect((error as RehashCollisionError).pairs).toEqual([
      ['p1', 'p2'],
      ['p3', 'p4'],
    ]);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('não deve tratar o mesmo RG em congregações diferentes como colisão', async () => {
    givenPassengers([buildRow({ id: 'p1', rg: '111' }), buildRow({ id: 'p2', congregationId: 'cong-2', rg: '111' })]);

    await expect(rehashPassengersRg(prisma, encryption, 'dry-run')).resolves.toMatchObject({ outdated: 2 });
  });

  it('deve falhar com o id do passageiro cujo RG não decifra, sem gravar nada', async () => {
    givenPassengers([
      buildRow({ id: 'p1', rg: '111' }),
      buildRow({ id: 'p-quebrado', rg: '222', rgEncrypted: 'isto-nao-e-um-rg-cifrado' }),
    ]);

    const error = await rehashPassengersRg(prisma, encryption, 'apply').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RehashDecryptionError);
    expect((error as RehashDecryptionError).passengerIds).toEqual(['p-quebrado']);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('deve informar todos os ids que não decifram, e não só o primeiro', async () => {
    givenPassengers([
      buildRow({ id: 'p1', rg: '111', rgEncrypted: 'lixo-1' }),
      buildRow({ id: 'p2', rg: '222', rgEncrypted: 'lixo-2' }),
    ]);

    await expect(rehashPassengersRg(prisma, encryption, 'dry-run')).rejects.toThrow(/p1, p2/);
  });

  it('não deve expor o RG nem o hash na mensagem de erro', async () => {
    givenPassengers([
      buildRow({ id: 'p1', rg: '123456789' }),
      buildRow({ id: 'p2', rg: '987654321', rgEncrypted: 'lixo' }),
    ]);

    const message = await rehashPassengersRg(prisma, encryption, 'apply').then(
      () => '',
      (e: Error) => e.message,
    );

    expect(message).toContain('p2');
    expect(message).not.toContain('123456789');
    expect(message).not.toContain(legacyHash('123456789'));
  });

  it('deve desfazer tudo quando um lote atualiza menos linhas que o esperado (RG mudou durante o recálculo)', async () => {
    givenPassengers([buildRow({ id: 'p1', rg: '111' }), buildRow({ id: 'p2', rg: '222' })]);
    prisma.$executeRaw.mockResolvedValue(1);

    await expect(rehashPassengersRg(prisma, encryption, 'apply')).rejects.toThrow('atualizou 1 de 2');
  });

  it('deve mandar ao UPDATE o índice lido de cada passageiro, para a escrita conferir que ele não mudou', async () => {
    givenPassengers([buildRow({ id: 'p1', rg: '111' })]);

    await rehashPassengersRg(prisma, encryption, 'apply');

    const [strings, , , oldHashes] = prisma.$executeRaw.mock.calls[0] as unknown as [
      TemplateStringsArray,
      string[],
      string[],
      string[],
    ];
    expect(oldHashes).toEqual([legacyHash('111')]);
    expect(strings.join('?')).toContain('p.rg_hash = v.old_hash');
  });
});

describe('parseRehashMode', () => {
  it.each([
    ['--dry-run', 'dry-run'],
    ['--apply', 'apply'],
    ['--verify', 'verify'],
  ])('deve aceitar %s como o modo %s', (flag, mode) => {
    expect(parseRehashMode([flag])).toBe(mode);
  });

  it('deve recusar a ausência de modo', () => {
    expect(() => parseRehashMode([])).toThrow('Informe exatamente um modo');
  });

  it('deve recusar dois modos', () => {
    expect(() => parseRehashMode(['--apply', '--verify'])).toThrow('Informe exatamente um modo');
  });

  it('deve recusar flag desconhecida', () => {
    expect(() => parseRehashMode(['--force'])).toThrow('Informe exatamente um modo');
  });

  it.each(['--constructor', '--toString', 'constructor', '__proto__'])(
    'não deve tratar %s, herdado de Object.prototype, como modo',
    (flag) => {
      expect(() => parseRehashMode([flag])).toThrow('Informe exatamente um modo');
    },
  );
});
