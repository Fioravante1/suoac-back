import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { PrismaClient } from '../generated/prisma/client';
import { EventStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { EventRetentionService } from './event-retention.service';

describe('EventRetentionService', () => {
  let service: EventRetentionService;
  let prisma: DeepMockProxy<PrismaClient>;
  let auditLogService: { buildCreateData: jest.Mock };

  beforeEach(async () => {
    prisma = mockDeep<PrismaClient>();
    auditLogService = {
      buildCreateData: jest.fn(
        (action: string, entity: string, entityId: string, userId: string | null, details: unknown) => ({
          action,
          entity,
          entityId,
          userId,
          details,
        }),
      ),
    };

    prisma.$transaction.mockImplementation(async (arg: unknown) => {
      if (typeof arg === 'function') {
        return (arg as (tx: PrismaClient) => Promise<unknown>)(prisma);
      }
      return Promise.all(arg as Promise<unknown>[]);
    });

    const module = await Test.createTestingModule({
      providers: [
        EventRetentionService,
        { provide: PrismaService, useValue: { client: prisma } },
        { provide: AuditLogService, useValue: auditLogService },
      ],
    }).compile();

    service = module.get(EventRetentionService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('deve retornar zeros sem abrir transação quando não há eventos elegíveis', async () => {
    prisma.event.findMany.mockResolvedValue([]);

    const result = await service.purgeExpiredEvents(new Date('2026-12-16T15:00:00.000Z'));

    expect(result).toEqual({ purged: 0, finished: 0, cancelled: 0 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('deve consultar FINISHED (>2 anos pelo último dia em SP) e CANCELLED (cancelledAt ou updatedAt)', async () => {
    prisma.event.findMany.mockResolvedValue([]);
    const now = new Date('2026-12-16T15:00:00.000Z');

    await service.purgeExpiredEvents(now);

    expect(prisma.event.findMany).toHaveBeenCalledWith({
      where: {
        OR: [
          {
            status: EventStatus.FINISHED,
            eventDays: { some: {} },
            NOT: { eventDays: { some: { date: { gte: new Date('2024-12-16T00:00:00.000Z') } } } },
          },
          {
            status: EventStatus.CANCELLED,
            OR: [
              { cancelledAt: { lt: new Date('2024-12-16T15:00:00.000Z') } },
              { cancelledAt: null, updatedAt: { lt: new Date('2024-12-16T15:00:00.000Z') } },
            ],
          },
        ],
      },
      select: { id: true, status: true, circuitId: true },
    });
  });

  it('deve remover eventos finalizados e cancelados elegíveis e gravar audit log de sistema', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    prisma.event.findMany.mockResolvedValue([
      { id: 'event-fin-1', status: EventStatus.FINISHED, circuitId: 'circuit-1' },
      { id: 'event-can-1', status: EventStatus.CANCELLED, circuitId: 'circuit-1' },
    ] as never);
    prisma.event.deleteMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 1 });
    prisma.auditLog.createMany.mockResolvedValue({ count: 2 });

    const result = await service.purgeExpiredEvents(new Date('2026-12-16T15:00:00.000Z'));

    expect(result).toEqual({ purged: 2, finished: 1, cancelled: 1 });
    expect(prisma.event.deleteMany).toHaveBeenNthCalledWith(1, {
      where: { id: 'event-fin-1', status: EventStatus.FINISHED },
    });
    expect(prisma.event.deleteMany).toHaveBeenNthCalledWith(2, {
      where: { id: 'event-can-1', status: EventStatus.CANCELLED },
    });
    expect(prisma.auditLog.createMany).toHaveBeenCalledTimes(1);
    expect(auditLogService.buildCreateData).toHaveBeenCalledWith('DELETE', 'Event', 'event-fin-1', null, {
      oldValues: { status: EventStatus.FINISHED, circuitId: 'circuit-1' },
      newValues: null,
      actor: { type: 'SYSTEM', job: 'event-retention-purge', retentionYears: 2 },
    });
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });

  it('deve gravar audit log e emitir warn apenas para os eventos efetivamente removidos em disputa concorrente', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    prisma.event.findMany.mockResolvedValue([
      { id: 'event-fin-1', status: EventStatus.FINISHED, circuitId: 'circuit-1' },
      { id: 'event-fin-2', status: EventStatus.FINISHED, circuitId: 'circuit-1' },
    ] as never);
    // Apenas o primeiro foi removido por esta instância; o segundo já havia sido removido por outra.
    prisma.event.deleteMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    prisma.auditLog.createMany.mockResolvedValue({ count: 1 });

    const result = await service.purgeExpiredEvents(new Date('2026-12-16T15:00:00.000Z'));

    expect(result).toEqual({ purged: 1, finished: 1, cancelled: 0 });
    expect(auditLogService.buildCreateData).toHaveBeenCalledTimes(1);
    expect(auditLogService.buildCreateData).toHaveBeenCalledWith(
      'DELETE',
      'Event',
      'event-fin-1',
      null,
      expect.any(Object),
    );
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('id=event-fin-1'));
  });

  it('deve permanecer idempotente sem gravar audit log nem emitir warn se outra instância já removeu tudo', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    prisma.event.findMany.mockResolvedValue([
      { id: 'event-fin-1', status: EventStatus.FINISHED, circuitId: 'circuit-1' },
    ] as never);
    prisma.event.deleteMany.mockResolvedValue({ count: 0 });

    const result = await service.purgeExpiredEvents(new Date('2026-12-16T15:00:00.000Z'));

    expect(result).toEqual({ purged: 0, finished: 0, cancelled: 0 });
    expect(prisma.auditLog.createMany).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('não deve propagar erro no handleCron quando o banco falhar', async () => {
    prisma.event.findMany.mockRejectedValue(new Error('conexão perdida'));

    await expect(service.handleCron()).resolves.toBeUndefined();
  });
});
