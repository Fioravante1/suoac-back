import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import type { PrismaClient } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { SeatAllocationService } from './seat-allocation.service';

// A escolha de quem recebe qual poltrona é SQL e está coberta em test/seat-allocation.e2e-spec.ts.
describe('SeatAllocationService', () => {
  let service: SeatAllocationService;
  let prismaMock: DeepMockProxy<PrismaClient>;

  beforeEach(() => {
    prismaMock = mockDeep<PrismaClient>();
    service = new SeatAllocationService(new AuditRecorder({ client: prismaMock } as unknown as PrismaService));
  });

  it('deve registrar na auditoria cada poltrona entregue', async () => {
    const seat = { eventPassengerId: 'ep-1', eventDayId: 'day-1', busId: 'bus-1', seatNumber: 3 };
    prismaMock.$queryRaw.mockResolvedValue([{ eventPassengerDayId: 'epd-1', ...seat }]);

    await service.fillFreeSeats(prismaMock, ['day-1'], 'REGISTRATION', 'user-1');

    expect(prismaMock.auditLog.createMany).toHaveBeenCalledWith({
      data: [
        {
          action: 'UPDATE',
          entity: 'EventPassengerDay',
          entityId: 'epd-1',
          userId: 'user-1',
          details: {
            oldValues: { busId: null, seatNumber: null },
            newValues: seat,
            changedFields: ['busId', 'seatNumber'],
          },
        },
      ],
    });
  });

  it('não deve gravar auditoria quando ninguém recebe poltrona', async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);

    await service.fillFreeSeats(prismaMock, ['day-1'], 'CONGREGATION', 'user-1');

    expect(prismaMock.auditLog.createMany).not.toHaveBeenCalled();
  });
});
