import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PassengerSuggestionsQueryDto } from './passenger-suggestions-query.dto';

async function invalidFields(query: object): Promise<string[]> {
  const errors = await validate(plainToInstance(PassengerSuggestionsQueryDto, query));
  return errors.map((error) => error.property);
}

describe('PassengerSuggestionsQueryDto', () => {
  describe('q', () => {
    it.each(['jo', 'José', '12.345.678-X', '12345'])('deve aceitar "%s"', async (q) => {
      expect(await invalidFields({ q })).toEqual([]);
    });

    it.each([undefined, '', '   ', 'j', ' j ', 'a'.repeat(201)])('deve recusar %p', async (q) => {
      expect(await invalidFields({ q })).toEqual(['q']);
    });

    it('deve recusar o parâmetro repetido', async () => {
      expect(await invalidFields({ q: ['jose', 'ana'] })).toEqual(['q']);
    });

    it('deve aparar os espaços das pontas', () => {
      expect(plainToInstance(PassengerSuggestionsQueryDto, { q: '  jose  ' }).q).toBe('jose');
    });
  });

  describe('limit', () => {
    it('deve usar 5 quando ausente', () => {
      expect(plainToInstance(PassengerSuggestionsQueryDto, { q: 'jose' }).limit).toBe(5);
    });

    it.each(['1', '20'])('deve aceitar %s', async (limit) => {
      expect(await invalidFields({ q: 'jose', limit })).toEqual([]);
    });

    it.each(['0', '21', '-1', '2.5', 'abc', ''])('deve recusar "%s"', async (limit) => {
      expect(await invalidFields({ q: 'jose', limit })).toEqual(['limit']);
    });
  });

  describe('congregationId', () => {
    it('deve aceitar um UUID', async () => {
      const congregationId = '11111111-1111-4111-8111-111111111111';
      expect(await invalidFields({ q: 'jose', congregationId })).toEqual([]);
    });

    it('deve recusar o que não é UUID', async () => {
      expect(await invalidFields({ q: 'jose', congregationId: 'abc' })).toEqual(['congregationId']);
    });
  });
});
