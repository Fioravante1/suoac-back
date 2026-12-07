import type { PrismaClient } from '../../generated/prisma/client';
import type { EncryptionService } from './encryption.service';

/**
 * Recalcula `passengers.rg_hash` com o HMAC-SHA256 do `EncryptionService` (SUC-94).
 *
 * A lógica mora aqui, e não em `scripts/`, porque o Jest só enxerga `src/`. O CLI
 * (`scripts/rehash-rg-hmac.ts`) apenas monta as dependências e chama esta função.
 *
 * Nada aqui loga ou devolve RG em texto, hash completo ou chave: só contagens e ids.
 */

export type RehashMode = 'apply' | 'dry-run' | 'verify';

export interface RehashResult {
  mode: RehashMode;
  /** Passageiros lidos. */
  total: number;
  /** Já com o índice HMAC correto. */
  alreadyCurrent: number;
  /** Com o índice desatualizado (SHA-256 puro). Em `apply`, é quanto foi gravado. */
  outdated: number;
}

/** Só o que o recálculo usa do serviço de criptografia: o mesmo código da API, sem cópia. */
export type RehashEncryption = Pick<EncryptionService, 'decrypt' | 'hash'>;

export class RehashDecryptionError extends Error {
  constructor(readonly passengerIds: string[]) {
    super(`Não foi possível decifrar o RG de ${passengerIds.length} passageiro(s): ${passengerIds.join(', ')}`);
    this.name = 'RehashDecryptionError';
  }
}

export class RehashCollisionError extends Error {
  /** Cada par é de passageiros da mesma congregação que gerariam o mesmo índice. */
  constructor(readonly pairs: Array<[string, string]>) {
    super(
      `RG duplicado na mesma congregação (${pairs.length} par(es) de passageiros com o mesmo índice): ${pairs
        .map(([first, second]) => `${first} e ${second}`)
        .join('; ')}`,
    );
    this.name = 'RehashCollisionError';
  }
}

/** `--verify` encontrou passageiros cujo índice não confere com o HMAC atual. */
export class RehashVerificationError extends Error {
  constructor(readonly outdated: number) {
    super(`${outdated} passageiro(s) com rg_hash diferente do HMAC calculado com a RG_HASH_KEY atual`);
    this.name = 'RehashVerificationError';
  }
}

export const REHASH_USAGE =
  'Uso: npx ts-node scripts/rehash-rg-hmac.ts <--dry-run | --apply | --verify>  (um, e só um)';

// Map, e não objeto: `--constructor` e `--toString` não podem virar modo por herança de Object.prototype.
const MODE_BY_FLAG = new Map<string, RehashMode>([
  ['--dry-run', 'dry-run'],
  ['--apply', 'apply'],
  ['--verify', 'verify'],
]);

/** Exige exatamente um modo; sem flag, com mais de uma ou com flag desconhecida, lança com o uso. */
export function parseRehashMode(args: string[]): RehashMode {
  const [flag, ...rest] = args;
  const mode = flag === undefined ? undefined : MODE_BY_FLAG.get(flag);

  if (mode === undefined || rest.length > 0) {
    throw new Error(`Informe exatamente um modo. ${REHASH_USAGE}`);
  }

  return mode;
}

const TRANSACTION_OPTIONS = { timeout: 60_000, maxWait: 15_000 } as const;
// Dois arrays de parâmetros por lote: muito abaixo do limite de 32 767 parâmetros do Postgres.
const UPDATE_BATCH_SIZE = 1000;

interface PassengerRow {
  id: string;
  congregationId: string;
  rgEncrypted: string;
  rgHash: string;
}

interface PlannedUpdate {
  id: string;
  /** Índice lido, só para o UPDATE conferir que ninguém o mudou desde a leitura. */
  oldRgHash: string;
  rgHash: string;
}

type ReadClient = Pick<PrismaClient, 'passenger'>;
type WriteClient = Pick<PrismaClient, 'passenger' | '$executeRaw'>;

async function loadPassengers(client: ReadClient): Promise<PassengerRow[]> {
  return client.passenger.findMany({
    select: { id: true, congregationId: true, rgEncrypted: true, rgHash: true },
    orderBy: { id: 'asc' },
  });
}

function tryDecrypt(encryption: RehashEncryption, passenger: PassengerRow): string | undefined {
  try {
    return encryption.decrypt(passenger.rgEncrypted);
  } catch {
    return undefined;
  }
}

/** Calcula o novo índice de cada passageiro; falha com todos os ids que não decifram. */
function computeNewHashes(passengers: PassengerRow[], encryption: RehashEncryption): Map<string, string> {
  const newHashes = new Map<string, string>();
  const undecryptable: string[] = [];

  for (const passenger of passengers) {
    const rg = tryDecrypt(encryption, passenger);
    if (rg === undefined) {
      undecryptable.push(passenger.id);
      continue;
    }
    newHashes.set(passenger.id, encryption.hash(rg));
  }

  if (undecryptable.length > 0) {
    throw new RehashDecryptionError(undecryptable);
  }

  return newHashes;
}

/**
 * Antes de gravar, garante em memória que `(congregationId, novoHash)` continua único. Reúne todas as
 * colisões antes de lançar. O caso real é um registro antigo (SHA-256) e outro já com HMAC, do mesmo RG.
 */
function assertNoCollisions(passengers: PassengerRow[], newHashes: Map<string, string>): void {
  const owners = new Map<string, string>();
  const pairs: Array<[string, string]> = [];

  for (const passenger of passengers) {
    const key = `${passenger.congregationId}:${newHashes.get(passenger.id)}`;
    const owner = owners.get(key);
    if (owner === undefined) {
      owners.set(key, passenger.id);
      continue;
    }
    pairs.push([owner, passenger.id]);
  }

  if (pairs.length > 0) {
    throw new RehashCollisionError(pairs);
  }
}

function chunk<T>(items: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );
}

// Um UPDATE por lote, não por passageiro: o script pode rodar de fora da VPS, e uma ida e volta
// ao banco por registro estouraria o timeout da transação com milhares de passageiros.
async function writeUpdates(client: WriteClient, updates: PlannedUpdate[]): Promise<void> {
  for (const batch of chunk(updates, UPDATE_BATCH_SIZE)) {
    const ids = batch.map((update) => update.id);
    const hashes = batch.map((update) => update.rgHash);
    const oldHashes = batch.map((update) => update.oldRgHash);

    const affected = await client.$executeRaw`
      UPDATE passengers AS p
      SET rg_hash = v.rg_hash
      FROM unnest(${ids}::uuid[], ${hashes}::text[], ${oldHashes}::text[]) AS v(id, rg_hash, old_hash)
      WHERE p.id = v.id AND p.rg_hash = v.old_hash
    `;

    // Menos linhas que o esperado: alguém mudou o RG entre a leitura e a escrita (o `old_hash` não
    // confere). Gravar o índice lido apagaria a mudança, então a transação inteira é desfeita.
    if (affected !== batch.length) {
      throw new Error(
        `Lote de recálculo atualizou ${affected} de ${batch.length} passageiros (algum mudou durante o recálculo); transação desfeita, rode de novo`,
      );
    }
  }
}

function plan(passengers: PassengerRow[], encryption: RehashEncryption): PlannedUpdate[] {
  const newHashes = computeNewHashes(passengers, encryption);
  assertNoCollisions(passengers, newHashes);

  return passengers
    .filter((passenger) => passenger.rgHash !== newHashes.get(passenger.id))
    .map((passenger) => ({ id: passenger.id, oldRgHash: passenger.rgHash, rgHash: newHashes.get(passenger.id)! }));
}

function summarize(mode: RehashMode, total: number, outdated: number): RehashResult {
  return { mode, total, alreadyCurrent: total - outdated, outdated };
}

/**
 * - `apply`: grava o novo índice, numa transação só. Qualquer falha desfaz tudo.
 * - `dry-run`: faz todas as checagens (decifra, calcula, procura colisão) e não grava.
 * - `verify`: não grava; lança `RehashVerificationError` se algum índice estiver desatualizado.
 */
export async function rehashPassengersRg(
  prisma: PrismaClient,
  encryption: RehashEncryption,
  mode: RehashMode,
): Promise<RehashResult> {
  if (mode !== 'apply') {
    const passengers = await loadPassengers(prisma);
    const updates = plan(passengers, encryption);

    if (mode === 'verify' && updates.length > 0) {
      throw new RehashVerificationError(updates.length);
    }

    return summarize(mode, passengers.length, updates.length);
  }

  // A leitura fica dentro da transação, mas em READ COMMITTED isso não congela o banco: a corrida com a API
  // é coberta pelo `old_hash` no UPDATE (ver `writeUpdates`).
  return prisma.$transaction(async (tx) => {
    const passengers = await loadPassengers(tx);
    const updates = plan(passengers, encryption);

    await writeUpdates(tx, updates);

    return summarize(mode, passengers.length, updates.length);
  }, TRANSACTION_OPTIONS);
}
