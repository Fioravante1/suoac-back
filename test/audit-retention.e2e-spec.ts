import { removeAuditPersonalData } from '../src/audit-log/audit-personal-data-removal';
import { AuditRetentionService } from '../src/audit-log/audit-retention.service';
import type { Prisma } from '../src/generated/prisma/client';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const NOW = new Date('2026-12-30T06:30:00.000Z');
const ENTITY_ID = '00000000-0000-4000-8000-000000000001';

function buildLog(overrides: Partial<Prisma.AuditLogCreateManyInput> = {}): Prisma.AuditLogCreateManyInput {
  return { action: 'UPDATE', entity: 'Event', entityId: ENTITY_ID, ...overrides };
}

describe('Prazo e limpeza dos registros de auditoria (e2e)', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await truncateAllTables(ctx.prisma);
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('apaga só o que passou de 2 anos, mesmo com mais de um lote vencido', async () => {
    const expired = new Date('2024-12-30T06:29:59.999Z');
    const onLimit = new Date('2024-12-30T06:30:00.000Z');
    await ctx.prisma.auditLog.createMany({
      data: [
        ...Array.from({ length: 1005 }, () => buildLog({ createdAt: expired })),
        buildLog({ createdAt: onLimit }),
        buildLog({ createdAt: NOW }),
      ],
    });
    const service = ctx.app.get(AuditRetentionService);

    await expect(service.purgeExpired(NOW)).resolves.toBe(1005);
    await expect(service.purgeExpired(NOW)).resolves.toBe(0);

    const kept = await ctx.prisma.auditLog.findMany({ orderBy: { createdAt: 'asc' } });
    expect(kept.map(({ createdAt }) => createdAt)).toEqual([onLimit, NOW]);
  });

  describe('remoção dos valores pessoais antigos', () => {
    const createdAt = new Date('2026-06-01T12:00:00.000Z');

    beforeEach(async () => {
      await ctx.prisma.auditLog.createMany({
        data: [
          buildLog({
            entity: 'Passenger',
            createdAt,
            details: { oldValues: { id: 'p-1', name: 'Ana' }, newValues: { id: 'p-1', name: 'Bia' } },
          }),
          buildLog({ entity: 'Payment', createdAt, details: { newValues: { amount: '40', observations: 'da Ana' } } }),
          buildLog({ entity: 'User', createdAt, details: { newValues: { name: 'Ana', role: 'CIRCUIT_ASSISTANT' } } }),
          buildLog({ createdAt, details: { oldValues: { status: 'OPEN' }, newValues: { status: 'CLOSED' } } }),
          buildLog({ createdAt }),
        ],
      });
    });

    const readLogs = (): Promise<object[]> => ctx.prisma.auditLog.findMany({ orderBy: { id: 'asc' } });

    it('a simulação só conta', async () => {
      const before = await readLogs();

      await expect(removeAuditPersonalData(ctx.prisma, 'dry-run', 2)).resolves.toEqual({
        mode: 'dry-run',
        scanned: 5,
        affected: 3,
        affectedByEntity: { Passenger: 1, Payment: 1, User: 1 },
      });
      expect(await readLogs()).toEqual(before);
    });

    it('a gravação tira só os valores, em lotes, e repeti-la não muda nada', async () => {
      await expect(removeAuditPersonalData(ctx.prisma, 'apply', 2)).resolves.toMatchObject({ scanned: 5, affected: 3 });

      const cleaned = await readLogs();
      expect(cleaned).toHaveLength(5);
      expect(JSON.stringify(cleaned)).not.toMatch(/Ana|Bia/);
      expect(cleaned).toContainEqual(
        expect.objectContaining({
          action: 'UPDATE',
          entity: 'Passenger',
          entityId: ENTITY_ID,
          createdAt,
          details: {
            oldValues: { id: 'p-1', name: '[REDACTED]' },
            newValues: { id: 'p-1', name: '[REDACTED]' },
            changedFields: ['name'],
          },
        }),
      );
      expect(cleaned).toContainEqual(
        expect.objectContaining({ details: { newValues: { amount: '40', observations: '[REDACTED]' } } }),
      );

      await expect(removeAuditPersonalData(ctx.prisma, 'apply', 2)).resolves.toMatchObject({ affected: 0 });
      expect(await readLogs()).toEqual(cleaned);
    });
  });
});
