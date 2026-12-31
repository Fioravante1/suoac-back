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
});
