import { InternalServerErrorException, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import { Prisma, type PrismaClient } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditRecorder } from './audit-recorder.service';
import type { AuditTransaction } from './interfaces/audit-entry.interface';

const USER_ID = 'a1b2c3d4-0000-0000-0000-000000000001';
const ENTITY_ID = 'a1b2c3d4-0000-0000-0000-000000000002';

describe('AuditRecorder', () => {
  let recorder: AuditRecorder;
  let rootClient: DeepMockProxy<PrismaClient>;
  let tx: { auditLog: { create: jest.Mock; createMany: jest.Mock } };

  // Só os dois métodos que o recorder usa; o resto do delegate não interessa aqui.
  const asTransaction = (): AuditTransaction => tx as never;

  beforeEach(async () => {
    rootClient = mockDeep<PrismaClient>();
    tx = { auditLog: { create: jest.fn().mockResolvedValue({}), createMany: jest.fn().mockResolvedValue({}) } };

    const module = await Test.createTestingModule({
      providers: [AuditRecorder, { provide: PrismaService, useValue: { client: rootClient } }],
    }).compile();

    recorder = module.get(AuditRecorder);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('deve gravar pela transação recebida, e não pelo cliente raiz', async () => {
    await recorder.record(asTransaction(), {
      action: 'UPDATE',
      entity: 'Payment',
      entityId: ENTITY_ID,
      userId: USER_ID,
      oldValues: { amount: new Prisma.Decimal(10), observations: 'pago pela Ana' },
      newValues: { amount: new Prisma.Decimal(20), observations: null },
    });

    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: {
        action: 'UPDATE',
        entity: 'Payment',
        entityId: ENTITY_ID,
        userId: USER_ID,
        details: {
          oldValues: { amount: '10' },
          newValues: { amount: '20' },
          changedFields: ['amount', 'observations'],
        },
      },
    });
    expect(rootClient.auditLog.create).not.toHaveBeenCalled();
  });

  it('deve propagar a falha da gravação, para a transação ser desfeita', async () => {
    tx.auditLog.create.mockRejectedValue(new Error('auditoria indisponível'));

    await expect(
      recorder.record(asTransaction(), { action: 'DELETE', entity: 'Bus', entityId: ENTITY_ID, userId: USER_ID }),
    ).rejects.toThrow('auditoria indisponível');
  });

  it('deve gravar vários registros num comando só, com o ator de sistema', async () => {
    const actor = { type: 'SYSTEM', job: 'event-lifecycle' } as const;

    await recorder.recordMany(asTransaction(), [
      { action: 'UPDATE', entity: 'Event', entityId: 'e-1', userId: null, newValues: { status: 'CLOSED' }, actor },
      { action: 'UPDATE', entity: 'Event', entityId: 'e-2', userId: null, newValues: { status: 'CLOSED' }, actor },
    ]);

    expect(tx.auditLog.createMany).toHaveBeenCalledTimes(1);
    expect(tx.auditLog.createMany).toHaveBeenCalledWith({
      data: ['e-1', 'e-2'].map((entityId) => ({
        action: 'UPDATE',
        entity: 'Event',
        entityId,
        userId: null,
        details: { oldValues: null, newValues: { status: 'CLOSED' }, actor },
      })),
    });
  });

  it('não deve ir ao banco quando não há o que registrar', async () => {
    await recorder.recordMany(asTransaction(), []);

    expect(tx.auditLog.createMany).not.toHaveBeenCalled();
  });

  it('deve registrar a exportação com o recorte do arquivo', async () => {
    await recorder.recordExport({
      entity: 'EventPayments',
      entityId: ENTITY_ID,
      userId: USER_ID,
      metadata: { eventId: ENTITY_ID, format: 'pdf', totalRows: 3 },
    });

    expect(rootClient.auditLog.create).toHaveBeenCalledWith({
      data: {
        action: 'EXPORT',
        entity: 'EventPayments',
        entityId: ENTITY_ID,
        userId: USER_ID,
        details: { oldValues: null, newValues: { eventId: ENTITY_ID, format: 'pdf', totalRows: 3 } },
      },
    });
  });

  it('deve recusar a exportação, sem contar a causa, quando o registro falha', async () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    rootClient.auditLog.create.mockRejectedValue(new Error('banco fora'));

    await expect(
      recorder.recordExport({ entity: 'EventPayments', entityId: ENTITY_ID, userId: USER_ID, metadata: {} }),
    ).rejects.toThrow(
      new InternalServerErrorException('Não foi possível gerar o arquivo. Tente novamente em instantes.'),
    );
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});
