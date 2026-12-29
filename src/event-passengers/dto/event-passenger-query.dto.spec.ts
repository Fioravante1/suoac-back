import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { EventPassengerQueryDto } from './event-passenger-query.dto';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-9222-222222222222';

describe('EventPassengerQueryDto', () => {
  describe('transformação de eventDayIds', () => {
    it('deve aceitar valor único e normalizar para array', () => {
      const dto = plainToInstance(EventPassengerQueryDto, { eventDayIds: UUID_A });
      expect(dto.eventDayIds).toEqual([UUID_A]);
    });

    it('deve aceitar valor repetido (array) e remover duplicados', () => {
      const dto = plainToInstance(EventPassengerQueryDto, { eventDayIds: [UUID_A, UUID_B, UUID_A] });
      expect(dto.eventDayIds).toEqual([UUID_A, UUID_B]);
    });

    it('deve aceitar CSV e aplicar trim em cada item', () => {
      const dto = plainToInstance(EventPassengerQueryDto, { eventDayIds: `${UUID_A} , ${UUID_B}` });
      expect(dto.eventDayIds).toEqual([UUID_A, UUID_B]);
    });
  });

  describe('validação de eventDayIds', () => {
    it('não deve ter erros quando todos os itens são UUID válidos', async () => {
      const dto = plainToInstance(EventPassengerQueryDto, { eventDayIds: [UUID_A, UUID_B] });
      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    });

    it('deve falhar na validação isUuid quando há item vazio (ex.: "uuid,")', async () => {
      const dto = plainToInstance(EventPassengerQueryDto, { eventDayIds: `${UUID_A},` });
      const errors = await validate(dto);

      const dayError = errors.find((e) => e.property === 'eventDayIds');
      expect(dayError).toBeDefined();
      expect(dayError!.constraints).toHaveProperty('isUuid');
    });
  });

  describe('transformação de name', () => {
    it('deve aplicar trim no nome', () => {
      const dto = plainToInstance(EventPassengerQueryDto, { name: '  joão  ' });
      expect(dto.name).toBe('joão');
    });
  });

  describe('q', () => {
    it('deve aplicar trim e aceitar RG com pontuação', async () => {
      const dto = plainToInstance(EventPassengerQueryDto, { q: '  12.345.678-x  ' });

      expect(dto.q).toBe('12.345.678-x');
      expect(await validate(dto)).toHaveLength(0);
    });

    it.each(['', '   '])('deve tratar "%s" como não informado e manter name', async (q) => {
      const dto = plainToInstance(EventPassengerQueryDto, { q, name: 'Maria' });

      expect(dto.q).toBeUndefined();
      expect(dto.name).toBe('Maria');
      expect(await validate(dto)).toHaveLength(0);
    });

    it('deve recusar mais de 200 caracteres', async () => {
      const errors = await validate(plainToInstance(EventPassengerQueryDto, { q: 'a'.repeat(201) }));

      expect(errors[0]?.constraints).toHaveProperty('maxLength');
    });
  });

  describe('daysMatch e sort', () => {
    it('deve assumir any e name quando não informados', () => {
      const dto = plainToInstance(EventPassengerQueryDto, {});

      expect(dto).toMatchObject({ daysMatch: 'any', sort: 'name' });
    });

    it.each([
      { daysMatch: 'any' },
      { daysMatch: 'all' },
      { sort: 'name' },
      { sort: 'congregation' },
      { sort: 'openAmount' },
      { sort: 'recent' },
    ])('deve aceitar %j', async (query) => {
      expect(await validate(plainToInstance(EventPassengerQueryDto, query))).toHaveLength(0);
    });

    it.each([{ daysMatch: 'none' }, { daysMatch: '' }, { sort: 'rg' }, { sort: ['name', 'recent'] }])(
      'deve recusar %j',
      async (query) => {
        const errors = await validate(plainToInstance(EventPassengerQueryDto, query));

        expect(errors[0]?.constraints).toHaveProperty('isIn');
      },
    );
  });

  describe('withoutSeat', () => {
    it.each([
      ['true', true],
      ['false', false],
      [true, true],
      [false, false],
    ])('deve converter %p em %p', async (value, expected) => {
      const dto = plainToInstance(EventPassengerQueryDto, { withoutSeat: value });

      expect(dto.withoutSeat).toBe(expected);
      expect(await validate(dto)).toHaveLength(0);
    });

    it.each(['1', '0', 'yes', 'TRUE', '', ['true', 'false']])('deve recusar %p', async (value) => {
      const errors = await validate(plainToInstance(EventPassengerQueryDto, { withoutSeat: value }));

      expect(errors[0]?.constraints).toHaveProperty('isBoolean');
    });
  });
});
