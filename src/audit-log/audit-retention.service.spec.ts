import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import type { PrismaClient } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditRetentionService } from './audit-retention.service';

const NOW = new Date('2026-12-30T06:30:00.000Z');

describe('AuditRetentionService', () => {
  let prisma: DeepMockProxy<PrismaClient>;
  let service: AuditRetentionService;
  let logSpy: jest.SpyInstance;

  beforeEach(async () => {
    prisma = mockDeep<PrismaClient>();
    const module = await Test.createTestingModule({
      providers: [AuditRetentionService, { provide: PrismaService, useValue: { client: prisma } }],
    }).compile();
    service = module.get(AuditRetentionService);
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('deve apagar em lotes até o primeiro incompleto e logar só a quantidade', async () => {
    prisma.auditLog.deleteMany
      .mockResolvedValueOnce({ count: 1000 })
      .mockResolvedValueOnce({ count: 1000 })
      .mockResolvedValueOnce({ count: 7 });

    await expect(service.purgeExpired(NOW)).resolves.toBe(2007);

    expect(prisma.auditLog.deleteMany).toHaveBeenCalledTimes(3);
    expect(prisma.auditLog.deleteMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date('2024-12-30T06:30:00.000Z') } },
      limit: 1000,
    });
    expect(logSpy.mock.calls).toEqual([['Registros de auditoria purgados — count=2007']]);
  });

  it('não deve logar quando não há registro vencido', async () => {
    prisma.auditLog.deleteMany.mockResolvedValue({ count: 0 });

    await expect(service.purgeExpired(NOW)).resolves.toBe(0);

    expect(prisma.auditLog.deleteMany).toHaveBeenCalledTimes(1);
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('não deve deixar o cron estourar exceção quando o banco falha', async () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    prisma.auditLog.deleteMany.mockRejectedValue(new Error('banco fora'));

    await expect(service.handlePurgeCron()).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});
