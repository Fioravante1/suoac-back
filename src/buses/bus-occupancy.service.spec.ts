import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mockDeep, mockReset } from 'jest-mock-extended';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { EncryptionService } from '../common/encryption/encryption.service';
import type { PrismaClient } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { BusOccupancyService } from './bus-occupancy.service';

const RG = '123456789';
const user: JwtPayload = {
  sub: 'user-1',
  email: 'coord@suoac.test',
  role: 'CIRCUIT_COORDINATOR',
  circuitId: 'circuit-1',
  congregationId: null,
};

interface BusRow {
  id: string;
  number: number;
  label: string | null;
  capacity: number;
}

interface DayRow {
  id: string;
  date: Date;
  label: string;
  status: string;
  departureTime: string;
  returnTime: string;
  buses: BusRow[];
}

interface SeatRow {
  eventDayId: string;
  busId: string | null;
  seatNumber: number | null;
}

function buildBus(id: string, number: number, capacity = 46): BusRow {
  return { id, number, label: null, capacity };
}

function buildDay(id: string, overrides: Partial<DayRow> = {}): DayRow {
  return {
    id,
    date: new Date('2027-07-01T00:00:00Z'),
    label: 'Dia 1',
    status: 'ACTIVE',
    departureTime: '06:30',
    returnTime: '18:00',
    buses: [],
    ...overrides,
  };
}

function buildSeat(eventDayId: string, busId: string | null = null, seatNumber: number | null = null): SeatRow {
  return { eventDayId, busId, seatNumber };
}

describe('BusOccupancyService', () => {
  let service: BusOccupancyService;
  const prismaMock = mockDeep<PrismaClient>();
  const encryptionMock = { decrypt: jest.fn() };

  beforeEach(async () => {
    mockReset(prismaMock);
    encryptionMock.decrypt.mockReset().mockReturnValue(RG);
    prismaMock.$transaction.mockImplementation((callback: unknown) =>
      (callback as (tx: unknown) => Promise<unknown>)(prismaMock),
    );
    const module = await Test.createTestingModule({
      providers: [
        BusOccupancyService,
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: EncryptionService, useValue: encryptionMock },
      ],
    }).compile();
    service = module.get(BusOccupancyService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getEventOccupancy', () => {
    function mockEvent(eventDays: DayRow[], seats: SeatRow[]): void {
      prismaMock.event.findUnique.mockResolvedValue({ circuitId: 'circuit-1', eventDays } as never);
      prismaMock.eventPassengerDay.findMany.mockResolvedValue(seats as never);
    }

    it('deve somar os ônibus do dia e separar quem está sem poltrona', async () => {
      mockEvent(
        [buildDay('day-1', { buses: [buildBus('bus-1', 1, 3), buildBus('bus-2', 2, 2)] })],
        [
          buildSeat('day-1', 'bus-1', 3),
          buildSeat('day-1'),
          buildSeat('day-1', 'bus-2', 1),
          buildSeat('day-1', 'bus-1', 1),
        ],
      );

      await expect(service.getEventOccupancy('event-1', user)).resolves.toEqual({
        days: [
          {
            eventDayId: 'day-1',
            date: new Date('2027-07-01T00:00:00Z'),
            label: 'Dia 1',
            status: 'ACTIVE',
            departureTime: '06:30',
            returnTime: '18:00',
            passengers: 4,
            capacity: 5,
            occupied: 3,
            free: 2,
            withoutSeat: 1,
            buses: [
              { id: 'bus-1', number: 1, label: null, capacity: 3, occupiedSeats: [1, 3] },
              { id: 'bus-2', number: 2, label: null, capacity: 2, occupiedSeats: [1] },
            ],
          },
        ],
      });
    });

    it('deve ordenar as poltronas por número, e não como texto', async () => {
      mockEvent(
        [buildDay('day-1', { buses: [buildBus('bus-1', 1)] })],
        [10, 9, 2].map((seatNumber) => buildSeat('day-1', 'bus-1', seatNumber)),
      );

      const { days } = await service.getEventOccupancy('event-1', user);

      expect(days[0]?.buses[0]?.occupiedSeats).toEqual([2, 9, 10]);
    });

    it('deve contar cada dia separadamente', async () => {
      mockEvent(
        [buildDay('day-1', { buses: [buildBus('bus-1', 1)] }), buildDay('day-2', { buses: [buildBus('bus-2', 1)] })],
        [buildSeat('day-1', 'bus-1', 1), buildSeat('day-2', 'bus-2', 1), buildSeat('day-2', 'bus-2', 2)],
      );

      const { days } = await service.getEventOccupancy('event-1', user);

      expect(days.map(({ passengers, occupied, free }) => ({ passengers, occupied, free }))).toEqual([
        { passengers: 1, occupied: 1, free: 45 },
        { passengers: 2, occupied: 2, free: 44 },
      ]);
    });

    it('deve responder zeros, e não erro, quando o dia não tem ônibus', async () => {
      mockEvent([buildDay('day-1')], [buildSeat('day-1'), buildSeat('day-1')]);

      const { days } = await service.getEventOccupancy('event-1', user);

      expect(days[0]).toMatchObject({
        passengers: 2,
        capacity: 0,
        occupied: 0,
        free: 0,
        withoutSeat: 2,
        buses: [],
      });
    });

    it('deve devolver o dia cancelado com o status', async () => {
      mockEvent([buildDay('day-1', { status: 'CANCELLED', buses: [buildBus('bus-1', 1)] })], [buildSeat('day-1')]);

      const { days } = await service.getEventOccupancy('event-1', user);

      expect(days[0]).toMatchObject({ status: 'CANCELLED', occupied: 0, free: 46, withoutSeat: 1 });
    });

    it('deve ler ônibus e poltronas do mesmo retrato, com duas leituras para 57 ônibus', async () => {
      mockEvent(
        ['day-1', 'day-2', 'day-3'].map((dayId) =>
          buildDay(dayId, { buses: Array.from({ length: 19 }, (_, i) => buildBus(`${dayId}-bus-${i}`, i + 1)) }),
        ),
        [],
      );

      await service.getEventOccupancy('event-1', user);

      expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'RepeatableRead' });
      expect(prismaMock.event.findUnique).toHaveBeenCalledTimes(1);
      expect(prismaMock.eventPassengerDay.findMany).toHaveBeenCalledTimes(1);
    });

    it('deve ler só as poltronas do evento pedido', async () => {
      mockEvent([], []);

      await service.getEventOccupancy('event-1', user);

      expect(prismaMock.eventPassengerDay.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { eventDay: { eventId: 'event-1' } } }),
      );
    });

    it('deve lançar NotFoundException quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await expect(service.getEventOccupancy('event-1', user)).rejects.toThrow(NotFoundException);
    });

    it('deve recusar evento de outro circuito sem ler as poltronas', async () => {
      mockEvent([], []);

      await expect(service.getEventOccupancy('event-1', { ...user, circuitId: 'circuit-2' })).rejects.toThrow(
        ForbiddenException,
      );
      expect(prismaMock.eventPassengerDay.findMany).not.toHaveBeenCalled();
    });
  });

  describe('getBusPassengers', () => {
    beforeEach(() => {
      prismaMock.bus.findUnique.mockResolvedValue({
        ...buildBus('bus-1', 1),
        eventDay: {
          id: 'day-1',
          date: new Date('2027-07-01T00:00:00Z'),
          label: 'Dia 1',
          departureTime: '06:30',
          returnTime: '18:00',
          event: { circuitId: 'circuit-1' },
        },
      } as never);
      prismaMock.eventPassengerDay.findMany.mockResolvedValue([
        {
          seatNumber: 1,
          eventPassenger: {
            id: 'ep-1',
            paymentStatus: 'PAID',
            passenger: { name: 'Maria Silva', rgEncrypted: 'cifrado' },
            congregation: { id: 'cong-1', name: 'Central' },
            eventPassengerDays: [{ eventDayId: 'day-1' }, { eventDayId: 'day-2' }],
          },
        },
      ] as never);
    });

    it('deve devolver o ônibus, o dia e os passageiros com o RG legível', async () => {
      await expect(service.getBusPassengers('bus-1', user)).resolves.toEqual({
        bus: { id: 'bus-1', number: 1, label: null, capacity: 46 },
        day: {
          eventDayId: 'day-1',
          date: new Date('2027-07-01T00:00:00Z'),
          label: 'Dia 1',
          departureTime: '06:30',
          returnTime: '18:00',
        },
        passengers: [
          {
            eventPassengerId: 'ep-1',
            seatNumber: 1,
            name: 'Maria Silva',
            rg: RG,
            congregation: { id: 'cong-1', name: 'Central' },
            paymentStatus: 'PAID',
            eventDayIds: ['day-1', 'day-2'],
          },
        ],
      });
      expect(encryptionMock.decrypt).toHaveBeenCalledWith('cifrado');
    });

    it('deve buscar só os passageiros do ônibus, por número de poltrona', async () => {
      await service.getBusPassengers('bus-1', user);

      expect(prismaMock.eventPassengerDay.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { busId: 'bus-1' }, orderBy: { seatNumber: 'asc' } }),
      );
    });

    it('não deve escrever RG nem nome nos logs', async () => {
      const spies = (['debug', 'log', 'warn', 'error'] as const).map((level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation(),
      );

      await service.getBusPassengers('bus-1', user);

      const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
      expect(logged).toContain('busId=bus-1');
      expect(logged).not.toContain(RG);
      expect(logged).not.toContain('Maria Silva');
    });

    it('deve lançar NotFoundException quando o ônibus não existe', async () => {
      prismaMock.bus.findUnique.mockResolvedValue(null);

      await expect(service.getBusPassengers('bus-1', user)).rejects.toThrow(NotFoundException);
    });

    it('deve recusar ônibus de outro circuito sem ler nem decifrar passageiros', async () => {
      await expect(service.getBusPassengers('bus-1', { ...user, circuitId: 'circuit-2' })).rejects.toThrow(
        ForbiddenException,
      );
      expect(prismaMock.eventPassengerDay.findMany).not.toHaveBeenCalled();
      expect(encryptionMock.decrypt).not.toHaveBeenCalled();
    });
  });

  describe('getPassengersWithoutSeat', () => {
    const registeredAt = new Date('2027-05-01T12:00:00Z');

    beforeEach(() => {
      prismaMock.event.findUnique.mockResolvedValue({ circuitId: 'circuit-1' } as never);
      prismaMock.eventDay.findFirst.mockResolvedValue({ id: 'day-1' } as never);
      prismaMock.eventPassengerDay.count.mockResolvedValue(21);
      prismaMock.eventPassengerDay.findMany.mockResolvedValue([
        {
          eventPassenger: {
            id: 'ep-1',
            createdAt: registeredAt,
            passenger: { name: 'Maria Silva' },
            congregation: { id: 'cong-1', name: 'Central' },
          },
        },
      ] as never);
    });

    it('deve devolver só os campos do contrato, com a paginação pedida', async () => {
      const result = await service.getPassengersWithoutSeat('event-1', 'day-1', user, { page: 3, limit: 10 });

      expect(result).toEqual({
        data: [
          {
            eventPassengerId: 'ep-1',
            name: 'Maria Silva',
            congregation: { id: 'cong-1', name: 'Central' },
            registeredAt,
          },
        ],
        meta: { total: 21, page: 3, limit: 10, totalPages: 3 },
      });
      expect(prismaMock.eventPassengerDay.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          // O id desempata inscrições da mesma hora: sem ele, alguém poderia se repetir ou sumir entre páginas.
          orderBy: [{ eventPassenger: { createdAt: 'asc' } }, { eventPassenger: { id: 'asc' } }],
          skip: 20,
          take: 10,
        }),
      );
    });

    it('deve ler a lista e o total do mesmo retrato do banco', async () => {
      await service.getPassengersWithoutSeat('event-1', 'day-1', user, {});

      expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'RepeatableRead' });
    });

    it('deve lançar NotFoundException quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await expect(service.getPassengersWithoutSeat('event-1', 'day-1', user, {})).rejects.toThrow(
        'Evento não encontrado',
      );
    });

    it('deve lançar NotFoundException quando o dia não é do evento', async () => {
      prismaMock.eventDay.findFirst.mockResolvedValue(null);

      await expect(service.getPassengersWithoutSeat('event-1', 'day-2', user, {})).rejects.toThrow(
        'Dia do evento não encontrado',
      );
      expect(prismaMock.eventDay.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'day-2', eventId: 'event-1' } }),
      );
    });

    it('deve recusar evento de outro circuito sem ler os passageiros', async () => {
      await expect(
        service.getPassengersWithoutSeat('event-1', 'day-1', { ...user, circuitId: 'circuit-2' }, {}),
      ).rejects.toThrow(ForbiddenException);
      expect(prismaMock.eventPassengerDay.findMany).not.toHaveBeenCalled();
    });
  });
});
