import { Test } from '@nestjs/testing';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import type { PassengerSuggestionResponse } from './interfaces/passenger-suggestion-response.interface';
import { PassengerSuggestionsController } from './passenger-suggestions.controller';
import { PassengerSuggestionsService } from './passenger-suggestions.service';

const USER: JwtPayload = {
  sub: 'user-1',
  email: 'user@suoac.test',
  role: 'CIRCUIT_COORDINATOR',
  circuitId: 'circuit-1',
  congregationId: null,
};

describe('PassengerSuggestionsController', () => {
  it('deve repassar evento, usuário e filtros ao service e devolver as sugestões', async () => {
    const suggestions: PassengerSuggestionResponse[] = [
      {
        passengerId: 'passenger-1',
        name: 'José Silva',
        rg: '12345678X',
        phone: null,
        congregationId: 'congregation-1',
        congregationName: 'Central',
        lastEvent: null,
        alreadyEnrolled: false,
      },
    ];
    const serviceMock = { findSuggestions: jest.fn().mockResolvedValue(suggestions) };
    const moduleRef = await Test.createTestingModule({
      controllers: [PassengerSuggestionsController],
      providers: [{ provide: PassengerSuggestionsService, useValue: serviceMock }],
    }).compile();
    const query = { q: 'jose', limit: 5 };

    const result = await moduleRef.get(PassengerSuggestionsController).findSuggestions('event-1', query, USER);

    expect(result).toEqual(suggestions);
    expect(serviceMock.findSuggestions).toHaveBeenCalledWith('event-1', USER, query);
  });
});
