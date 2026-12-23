import { Test } from '@nestjs/testing';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { BusOccupancyController } from './bus-occupancy.controller';
import { BusOccupancyService } from './bus-occupancy.service';

describe('BusOccupancyController', () => {
  const user: JwtPayload = {
    sub: 'user-1',
    email: 'coord@suoac.test',
    role: 'CIRCUIT_COORDINATOR',
    circuitId: 'circuit-1',
    congregationId: null,
  };
  const serviceMock = {
    getEventOccupancy: jest.fn(),
    getBusPassengers: jest.fn(),
    getPassengersWithoutSeat: jest.fn(),
  };
  let controller: BusOccupancyController;

  beforeEach(async () => {
    jest.resetAllMocks();
    const module = await Test.createTestingModule({
      controllers: [BusOccupancyController],
      providers: [{ provide: BusOccupancyService, useValue: serviceMock }],
    }).compile();
    controller = module.get(BusOccupancyController);
  });

  it('deve delegar a ocupação do evento ao service', async () => {
    const occupancy = { days: [] };
    serviceMock.getEventOccupancy.mockResolvedValue(occupancy);

    await expect(controller.getEventOccupancy('event-1', user)).resolves.toBe(occupancy);
    expect(serviceMock.getEventOccupancy).toHaveBeenCalledWith('event-1', user);
  });

  it('deve delegar a lista de quem está sem poltrona ao service', async () => {
    const list = { data: [], meta: { total: 0, page: 2, limit: 10, totalPages: 0 } };
    serviceMock.getPassengersWithoutSeat.mockResolvedValue(list);
    const query = { page: 2, limit: 10 };

    await expect(controller.getPassengersWithoutSeat('event-1', 'day-1', query, user)).resolves.toBe(list);
    expect(serviceMock.getPassengersWithoutSeat).toHaveBeenCalledWith('event-1', 'day-1', user, query);
  });

  it('deve delegar os passageiros do ônibus ao service', async () => {
    const passengers = { passengers: [] };
    serviceMock.getBusPassengers.mockResolvedValue(passengers);

    await expect(controller.getBusPassengers('bus-1', user)).resolves.toBe(passengers);
    expect(serviceMock.getBusPassengers).toHaveBeenCalledWith('bus-1', user);
  });
});
