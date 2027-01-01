import { ConflictException } from '@nestjs/common';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Prisma, type PrismaClient } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { SeatAllocationService } from './seat-allocation.service';
import { SeatReassignmentService } from './seat-reassignment.service';

const USER: JwtPayload = {
  sub: 'user-1',
  email: 'coord@suoac.test',
  role: 'CIRCUIT_COORDINATOR',
  circuitId: 'circuit-1',
  congregationId: null,
};

// Os erros do contrato passam pelo pipeline HTTP em event-passengers/move-seat.http-contract.spec.ts.
describe('SeatReassignmentService', () => {
  let service: SeatReassignmentService;
  let prismaMock: DeepMockProxy<PrismaClient>;

  function mockCurrentSeat(seat: { busId: string | null; seatNumber: number | null }): void {
    prismaMock.eventPassengerDay.findUnique
      .mockResolvedValueOnce({
        id: 'epd-1',
        ...seat,
        eventDay: { status: 'ACTIVE', event: { status: 'OPEN' } },
      } as never)
      .mockResolvedValueOnce(null);
  }

  beforeEach(() => {
    prismaMock = mockDeep<PrismaClient>();
    prismaMock.$transaction.mockImplementation((callback: unknown) =>
      (callback as (tx: unknown) => Promise<unknown>)(prismaMock),
    );
    prismaMock.eventPassenger.findUnique.mockResolvedValue({
      eventId: 'event-1',
      event: { circuitId: 'circuit-1' },
    } as never);
    prismaMock.bus.findUnique.mockResolvedValue({
      id: 'bus-2',
      number: 2,
      capacity: 46,
      eventDayId: 'day-1',
    } as never);

    const prisma = { client: prismaMock } as unknown as PrismaService;
    const auditRecorder = new AuditRecorder(prisma);
    service = new SeatReassignmentService(prisma, auditRecorder, new SeatAllocationService(auditRecorder));
  });

  it('deve trocar a poltrona e registrar na auditoria a anterior e a nova', async () => {
    mockCurrentSeat({ busId: 'bus-1', seatNumber: 7 });

    const response = await service.moveSeat('ep-1', 'day-1', { busId: 'bus-2', seatNumber: 12 }, USER);

    expect(response).toEqual({
      eventPassengerId: 'ep-1',
      eventDayId: 'day-1',
      busId: 'bus-2',
      busNumber: 2,
      seatNumber: 12,
    });
    expect(prismaMock.eventPassengerDay.update).toHaveBeenCalledWith({
      where: { id: 'epd-1' },
      data: { busId: 'bus-2', seatNumber: 12 },
    });
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
      data: {
        action: 'UPDATE',
        entity: 'EventPassengerDay',
        entityId: 'epd-1',
        userId: 'user-1',
        details: {
          oldValues: { busId: 'bus-1', seatNumber: 7 },
          newValues: { eventPassengerId: 'ep-1', eventDayId: 'day-1', busId: 'bus-2', seatNumber: 12 },
          changedFields: ['busId', 'seatNumber'],
        },
      },
    });
  });

  it('deve dar poltrona a quem estava sem', async () => {
    mockCurrentSeat({ busId: null, seatNumber: null });

    await expect(service.moveSeat('ep-1', 'day-1', { busId: 'bus-2', seatNumber: 1 }, USER)).resolves.toMatchObject({
      busNumber: 2,
      seatNumber: 1,
    });
  });

  it('não deve gravar nada ao pedir a poltrona atual', async () => {
    mockCurrentSeat({ busId: 'bus-2', seatNumber: 12 });

    await expect(service.moveSeat('ep-1', 'day-1', { busId: 'bus-2', seatNumber: 12 }, USER)).resolves.toMatchObject({
      busId: 'bus-2',
      seatNumber: 12,
    });

    expect(prismaMock.eventPassengerDay.update).not.toHaveBeenCalled();
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
  });

  it('deve responder SEAT_TAKEN quando o índice único recusa a poltrona', async () => {
    mockCurrentSeat({ busId: 'bus-1', seatNumber: 7 });
    prismaMock.eventPassengerDay.update.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint', { code: 'P2002', clientVersion: '7' }),
    );

    const move = service.moveSeat('ep-1', 'day-1', { busId: 'bus-2', seatNumber: 12 }, USER);

    await expect(move).rejects.toThrow(ConflictException);
    await expect(move).rejects.toMatchObject({ response: { code: 'SEAT_TAKEN' } });
  });
});
