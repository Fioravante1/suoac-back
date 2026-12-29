import { Test } from '@nestjs/testing';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { BusesController } from './buses.controller';
import { BusesService } from './buses.service';

describe('BusesController', () => {
  it('deve delegar o cadastro ao service e devolver o resultado', async () => {
    const buses = [{ id: 'bus-1', eventDayId: 'day-1', number: 1, capacity: 46, label: null }];
    const serviceMock = { create: jest.fn().mockResolvedValue(buses) };
    const module = await Test.createTestingModule({
      controllers: [BusesController],
      providers: [{ provide: BusesService, useValue: serviceMock }],
    }).compile();
    const user: JwtPayload = {
      sub: 'user-1',
      email: 'coord@suoac.test',
      role: 'CIRCUIT_COORDINATOR',
      circuitId: 'circuit-1',
      congregationId: null,
    };
    const dto = { eventDayIds: ['day-1'], quantity: 1 };

    await expect(module.get(BusesController).create('event-1', dto, user)).resolves.toEqual(buses);
    expect(serviceMock.create).toHaveBeenCalledWith('event-1', dto, user);
  });
});
