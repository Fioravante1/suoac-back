import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import type { PrismaClient } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { BusesService } from './buses.service';
import { SeatAllocationService } from './seat-allocation.service';

const EVENT_ID = 'event-1';
const CIRCUIT_ID = 'circuit-1';

interface BusInput {
  eventDayId: string;
  number: number;
  capacity: number;
  label: string | null;
}

function buildUser(overrides: Partial<JwtPayload> = {}): JwtPayload {
  return {
    sub: 'user-1',
    email: 'coord@suoac.test',
    role: 'CIRCUIT_COORDINATOR',
    circuitId: CIRCUIT_ID,
    congregationId: null,
    ...overrides,
  };
}

describe('BusesService', () => {
  let service: BusesService;
  let prismaMock: DeepMockProxy<PrismaClient>;
  let seatAllocationMock: { fillFreeSeats: jest.Mock };

  beforeEach(async () => {
    prismaMock = mockDeep<PrismaClient>();
    seatAllocationMock = { fillFreeSeats: jest.fn().mockResolvedValue(undefined) };
    prismaMock.$transaction.mockImplementation((callback: unknown) =>
      (callback as (tx: unknown) => Promise<unknown>)(prismaMock),
    );
    prismaMock.event.findUnique.mockResolvedValue({ circuitId: CIRCUIT_ID, status: 'OPEN' } as never);
    prismaMock.eventDay.findMany.mockResolvedValue([
      { id: 'day-1', status: 'ACTIVE' },
      { id: 'day-2', status: 'ACTIVE' },
    ] as never);
    (prismaMock.bus.groupBy as unknown as jest.Mock).mockResolvedValue([]);
    // Devolve em ordem inversa: o banco não garante a ordem do RETURNING.
    prismaMock.bus.createManyAndReturn.mockImplementation(((args: { data: BusInput[] }) =>
      Promise.resolve(args.data.map((bus) => ({ ...bus, id: `${bus.eventDayId}-${bus.number}` })).reverse())) as never);

    const module = await Test.createTestingModule({
      providers: [
        BusesService,
        AuditRecorder,
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: SeatAllocationService, useValue: seatAllocationMock },
      ],
    }).compile();

    service = module.get(BusesService);
  });

  describe('create', () => {
    const dto = { eventDayIds: ['day-2', 'day-1'], quantity: 2 };

    it('deve criar a quantidade pedida em cada dia, ordenada por dia e número', async () => {
      const result = await service.create(EVENT_ID, { ...dto, label: 'Viação Exemplo' }, buildUser());

      expect(result).toEqual([
        { id: 'day-1-1', eventDayId: 'day-1', number: 1, capacity: 46, label: 'Viação Exemplo' },
        { id: 'day-1-2', eventDayId: 'day-1', number: 2, capacity: 46, label: 'Viação Exemplo' },
        { id: 'day-2-1', eventDayId: 'day-2', number: 1, capacity: 46, label: 'Viação Exemplo' },
        { id: 'day-2-2', eventDayId: 'day-2', number: 2, capacity: 46, label: 'Viação Exemplo' },
      ]);
    });

    it('deve continuar a numeração do último ônibus de cada dia', async () => {
      (prismaMock.bus.groupBy as unknown as jest.Mock).mockResolvedValue([
        { eventDayId: 'day-2', _max: { number: 3 } },
      ]);

      const result = await service.create(EVENT_ID, dto, buildUser());

      expect(result.map(({ eventDayId, number }) => [eventDayId, number])).toEqual([
        ['day-1', 1],
        ['day-1', 2],
        ['day-2', 4],
        ['day-2', 5],
      ]);
    });

    it('deve gravar label null quando não informado', async () => {
      const result = await service.create(EVENT_ID, dto, buildUser());

      expect(result.every((bus) => bus.label === null)).toBe(true);
    });

    it('deve alocar quem está sem poltrona, por congregação, depois de criar os ônibus', async () => {
      await service.create(EVENT_ID, dto, buildUser());

      expect(seatAllocationMock.fillFreeSeats).toHaveBeenCalledWith(
        prismaMock,
        ['day-1', 'day-2'],
        'CONGREGATION',
        'user-1',
      );
      expect(prismaMock.bus.createManyAndReturn.mock.invocationCallOrder[0]).toBeLessThan(
        seatAllocationMock.fillFreeSeats.mock.invocationCallOrder[0]!,
      );
    });

    it('deve registrar um audit log por ônibus', async () => {
      await service.create(EVENT_ID, dto, buildUser());

      const data = prismaMock.auditLog.createMany.mock.calls[0]?.[0]?.data;
      expect(data).toHaveLength(4);
      expect(data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ action: 'CREATE', entity: 'Bus', entityId: 'day-1-1', userId: 'user-1' }),
        ]),
      );
    });

    it('deve reler o evento, os dias e o último número só depois de travar o evento', async () => {
      await service.create(EVENT_ID, dto, buildUser());

      const lockOrder = prismaMock.$queryRaw.mock.invocationCallOrder[0] ?? Infinity;
      // A primeira leitura do evento é a da autorização, antes da transação.
      const [, eventRereadOrder] = prismaMock.event.findUnique.mock.invocationCallOrder;
      const [daysOrder] = prismaMock.eventDay.findMany.mock.invocationCallOrder;
      const [numberOrder] = (prismaMock.bus.groupBy as unknown as jest.Mock).mock.invocationCallOrder;

      expect(eventRereadOrder).toBeGreaterThan(lockOrder);
      expect(daysOrder).toBeGreaterThan(lockOrder);
      expect(numberOrder).toBeGreaterThan(lockOrder);
    });

    it.each(['DRAFT', 'OPEN', 'CLOSED'])('deve aceitar evento em %s', async (status) => {
      prismaMock.event.findUnique.mockResolvedValue({ circuitId: CIRCUIT_ID, status } as never);

      await expect(service.create(EVENT_ID, dto, buildUser())).resolves.toHaveLength(4);
    });

    it.each(['FINISHED', 'CANCELLED'])('deve lançar ConflictException quando o evento está em %s', async (status) => {
      prismaMock.event.findUnique.mockResolvedValue({ circuitId: CIRCUIT_ID, status } as never);

      await expect(service.create(EVENT_ID, dto, buildUser())).rejects.toThrow(ConflictException);
      expect(prismaMock.bus.createManyAndReturn).not.toHaveBeenCalled();
    });

    it('deve lançar ConflictException quando um dos dias está cancelado', async () => {
      prismaMock.eventDay.findMany.mockResolvedValue([
        { id: 'day-1', status: 'ACTIVE' },
        { id: 'day-2', status: 'CANCELLED' },
      ] as never);

      await expect(service.create(EVENT_ID, dto, buildUser())).rejects.toThrow(ConflictException);
      expect(prismaMock.bus.createManyAndReturn).not.toHaveBeenCalled();
    });

    it('deve lançar BadRequestException quando um dia não pertence ao evento', async () => {
      prismaMock.eventDay.findMany.mockResolvedValue([{ id: 'day-1', status: 'ACTIVE' }] as never);

      await expect(service.create(EVENT_ID, dto, buildUser())).rejects.toThrow(BadRequestException);
      expect(prismaMock.bus.createManyAndReturn).not.toHaveBeenCalled();
    });

    it('deve lançar NotFoundException quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await expect(service.create(EVENT_ID, dto, buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar ForbiddenException quando o evento é de outro circuito', async () => {
      await expect(service.create(EVENT_ID, dto, buildUser({ circuitId: 'outro' }))).rejects.toThrow(
        ForbiddenException,
      );
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });
  });
});
