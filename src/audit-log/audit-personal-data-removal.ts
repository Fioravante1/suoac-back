import type { Prisma, PrismaClient } from '../generated/prisma/client';
import { listChangedFields } from './audit-details.util';
import { findAuditFieldRules, type AuditFieldRule } from './audit-fields';

/**
 * Remove dos registros antigos de `audit_logs` os valores pessoais, mantendo quem fez, o que fez e quando
 * (SUC-184). A lógica mora aqui, e não em `scripts/`, porque o Jest só enxerga `src/`; o CLI é
 * `scripts/remove-audit-personal-data.ts`. Nunca roda sozinha: não é migration nem job.
 *
 * Nada aqui loga ou devolve valor: só contagens por entidade.
 */

export type RemovalMode = 'dry-run' | 'apply';

export interface RemovalResult {
  mode: RemovalMode;
  /** Registros lidos. */
  scanned: number;
  /** Registros com valor pessoal, por entidade. Em `apply`, é quanto foi gravado. */
  affectedByEntity: Record<string, number>;
  affected: number;
}

export const REMOVAL_USAGE =
  'Uso: npx ts-node scripts/remove-audit-personal-data.ts [--dry-run | --apply --confirm=<NODE_ENV>]';

export const REMOVED_VALUE = '[REDACTED]';

const DEFAULT_BATCH_SIZE = 500;

/**
 * Campos pessoais em qualquer objeto sem regra própria. Aqui é lista de recusa, ao contrário da gravação
 * nova: o combinado é tirar só o valor pessoal e manter o restante do registro antigo.
 */
const PERSONAL_FIELDS = new Set([
  'name',
  'email',
  'phone',
  'rg',
  'rgEncrypted',
  'rgHash',
  'cpf',
  'observations',
  'exemptionReason',
  'description',
  'declineReason',
  'passwordHash',
  'tokenHash',
]);

/** Que forma tem o objeto guardado sob cada chave de relação. */
const SHAPE_BY_KEY = new Map([
  ['actor', 'User'],
  ['user', 'User'],
  ['createdBy', 'User'],
  ['cancelledBy', 'User'],
  ['finalizedBy', 'User'],
  ['registeredBy', 'User'],
  ['passenger', 'Passenger'],
  ['event', 'Event'],
  ['eventDay', 'EventDay'],
  ['eventDays', 'EventDay'],
  ['eventPassenger', 'EventPassenger'],
  ['eventPassengerDays', 'EventPassengerDay'],
  ['bus', 'Bus'],
  ['buses', 'Bus'],
  ['congregation', 'Congregation'],
  ['circuit', 'Circuit'],
]);

type JsonRecord = Record<string, unknown>;

interface AuditRow {
  id: string;
  entity: string;
  details: unknown;
}

/** Sem flag, simula. Para gravar, exige `--apply` e o nome do ambiente em `--confirm`. */
export function parseRemovalMode(args: string[], environment: string): RemovalMode {
  if (args.length === 0 || (args.length === 1 && args[0] === '--dry-run')) {
    return 'dry-run';
  }

  const isConfirmed = args.length === 2 && args.includes('--apply') && args.includes(`--confirm=${environment}`);

  if (!isConfirmed) {
    throw new Error(
      `Argumentos inválidos. Para gravar neste ambiente: --apply --confirm=${environment}. ${REMOVAL_USAGE}`,
    );
  }

  return 'apply';
}

/** Devolve o `details` sem valores pessoais, ou `null` quando não há nada a remover. */
export function removePersonalData(entity: string, details: unknown): JsonRecord | null {
  if (!isRecord(details)) {
    return null;
  }

  const cleaned: JsonRecord = Object.fromEntries(
    Object.entries(details).map(([key, value]) => {
      const isSnapshot = key === 'oldValues' || key === 'newValues';

      return [key, cleanNested(isSnapshot ? entity : SHAPE_BY_KEY.get(key), value)];
    }),
  );

  if (JSON.stringify(cleaned) === JSON.stringify(details)) {
    return null;
  }

  // Sem os valores não se vê mais o que mudou: o nome dos campos é guardado antes de removê-los.
  const { oldValues, newValues } = details;
  const rules = findAuditFieldRules(entity);
  const canCompare = rules && isRecord(oldValues) && isRecord(newValues) && !('changedFields' in details);

  return canCompare ? { ...cleaned, changedFields: listChangedFields(rules, oldValues, newValues) } : cleaned;
}

function cleanNested(shape: string | undefined, value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => cleanNested(shape, item));
  }

  return isRecord(value) ? cleanRecord(shape, value) : value;
}

function cleanRecord(shape: string | undefined, record: JsonRecord): JsonRecord {
  const rules = shape === undefined ? undefined : findAuditFieldRules(shape);

  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => {
      if (value !== null && isPersonal(key, rules?.get(key))) {
        return [key, REMOVED_VALUE];
      }

      return [key, cleanNested(SHAPE_BY_KEY.get(key), value)];
    }),
  );
}

function isPersonal(key: string, rule: AuditFieldRule | undefined): boolean {
  if (rule === undefined || rule === 'ignored') {
    return PERSONAL_FIELDS.has(key);
  }

  return rule === 'name-only';
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Percorre a tabela pelo id, um lote por vez. Cada lote é um `UPDATE` só, então uma interrupção deixa
 * lotes inteiros prontos, e rodar de novo continua de onde falta: registro já limpo não é tocado.
 */
export async function removeAuditPersonalData(
  prisma: Pick<PrismaClient, 'auditLog' | '$executeRaw'>,
  mode: RemovalMode,
  batchSize = DEFAULT_BATCH_SIZE,
): Promise<RemovalResult> {
  const affectedByEntity = new Map<string, number>();
  let scanned = 0;
  let cursor: string | undefined;
  let hasMore = true;

  // Paginação por cursor: o total de lotes só se conhece ao chegar no último.
  while (hasMore) {
    const rows: AuditRow[] = await prisma.auditLog.findMany({
      where: cursor === undefined ? {} : { id: { gt: cursor } },
      orderBy: { id: 'asc' },
      take: batchSize,
      select: { id: true, entity: true, details: true },
    });
    const updates = rows.flatMap(({ id, entity, details }) => {
      const cleaned = removePersonalData(entity, details);

      return cleaned ? [{ id, entity, details: cleaned }] : [];
    });

    if (mode === 'apply' && updates.length > 0) {
      await writeBatch(prisma, updates);
    }

    for (const { entity } of updates) {
      affectedByEntity.set(entity, (affectedByEntity.get(entity) ?? 0) + 1);
    }

    scanned += rows.length;
    cursor = rows.at(-1)?.id;
    hasMore = rows.length === batchSize;
  }

  return {
    mode,
    scanned,
    affectedByEntity: Object.fromEntries([...affectedByEntity].sort(([a], [b]) => a.localeCompare(b))),
    affected: [...affectedByEntity.values()].reduce((sum, count) => sum + count, 0),
  };
}

async function writeBatch(
  prisma: Pick<Prisma.TransactionClient, '$executeRaw'>,
  updates: Array<{ id: string; details: JsonRecord }>,
): Promise<void> {
  const ids = updates.map(({ id }) => id);
  const details = updates.map((update) => JSON.stringify(update.details));

  await prisma.$executeRaw`
    UPDATE audit_logs AS a
    SET details = v.details::jsonb
    FROM unnest(${ids}::uuid[], ${details}::text[]) AS v(id, details)
    WHERE a.id = v.id
  `;
}
