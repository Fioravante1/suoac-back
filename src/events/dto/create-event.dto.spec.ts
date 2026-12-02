import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { EventType } from '../../generated/prisma/enums';
import { CreateEventDto } from './create-event.dto';
import { UpdateEventDto } from './update-event.dto';

// ── Helpers ──────────────────────────────────────────────────────
function buildRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: 'Congresso Regional 2026',
    type: EventType.REGIONAL_CONVENTION,
    ticketPrice: 40,
    registrationDeadline: '2026-10-12',
    paymentDeadline: '2026-10-19',
    venue: 'Salão de Assembleias',
    address: 'Rua das Flores, 100',
    city: 'Campinas',
    state: 'SP',
    date: '2026-10-23',
    endDate: '2026-10-25',
    departureTime: '06:30',
    returnTime: '18:30',
    ...overrides,
  };
}

/** Mensagens de erro por campo, para a asserção ficar legível. */
async function messagesByField(dto: object): Promise<Record<string, string[]>> {
  const errors = await validate(dto);

  return Object.fromEntries(errors.map((error) => [error.property, Object.values(error.constraints ?? {})]));
}

const INVALID_DATES = [
  ['com hora', '2026-10-12T10:00:00.000Z'],
  ['no formato brasileiro', '12/10/2026'],
  ['que não existe', '2026-02-30'],
  ['vazia', ''],
];

// ── Test Suite ───────────────────────────────────────────────────
describe('CreateEventDto', () => {
  it('deve aceitar as datas no formato AAAA-MM-DD', async () => {
    expect(await messagesByField(plainToInstance(CreateEventDto, buildRaw()))).toEqual({});
  });

  describe.each(['registrationDeadline', 'paymentDeadline', 'date', 'endDate'])('%s', (field) => {
    it.each(INVALID_DATES)('deve recusar a data %s, dizendo o formato', async (_case, value) => {
      const messages = await messagesByField(plainToInstance(CreateEventDto, buildRaw({ [field]: value })));

      expect(messages[field]).toContain(`${field} deve ser uma data no formato AAAA-MM-DD`);
    });
  });

  describe('days', () => {
    const day = { date: '2026-10-23', departureTime: '06:30', returnTime: '18:30' };

    function buildDaysRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
      const { date: _date, endDate: _endDate, departureTime: _dep, returnTime: _ret, ...base } = buildRaw();

      return { ...base, days: [day], ...overrides };
    }

    it('deve aceitar days sem date, endDate nem horários do formato legado', async () => {
      expect(await messagesByField(plainToInstance(CreateEventDto, buildDaysRaw()))).toEqual({});
    });

    it('deve ignorar a validação de date, endDate e horários legados quando days vem', async () => {
      const raw = buildDaysRaw({ date: '23/10/2026', endDate: 'lixo', departureTime: 'cedo', returnTime: '' });

      expect(await messagesByField(plainToInstance(CreateEventDto, raw))).toEqual({});
    });

    it('deve aceitar o evento sem address, city e state', async () => {
      const { address: _a, city: _c, state: _s, ...raw } = buildDaysRaw();

      expect(await messagesByField(plainToInstance(CreateEventDto, raw))).toEqual({});
    });

    it('deve exigir date e horários quando days não vem', async () => {
      const { date: _d, departureTime: _dep, returnTime: _ret, ...raw } = buildRaw();
      const messages = await messagesByField(plainToInstance(CreateEventDto, raw));

      expect(Object.keys(messages).sort()).toEqual(['date', 'departureTime', 'returnTime']);
    });

    it('deve recusar days vazio', async () => {
      const messages = await messagesByField(plainToInstance(CreateEventDto, buildDaysRaw({ days: [] })));

      expect(messages['days']).toBeDefined();
    });

    it('deve recusar mais de 14 dias', async () => {
      const days = Array.from({ length: 15 }, () => day);
      const messages = await messagesByField(plainToInstance(CreateEventDto, buildDaysRaw({ days })));

      expect(messages['days']).toBeDefined();
    });

    it('deve aceitar 14 dias', async () => {
      const days = Array.from({ length: 14 }, () => day);

      expect(await messagesByField(plainToInstance(CreateEventDto, buildDaysRaw({ days })))).toEqual({});
    });

    it.each(INVALID_DATES)('deve recusar um dia com a data %s', async (_case, value) => {
      const raw = buildDaysRaw({ days: [{ ...day, date: value }] });
      const [error] = await validate(plainToInstance(CreateEventDto, raw));

      expect(error?.property).toBe('days');
    });

    it('deve recusar um dia com horário fora do formato HH:mm', async () => {
      const raw = buildDaysRaw({ days: [{ ...day, departureTime: '6h30' }] });
      const [error] = await validate(plainToInstance(CreateEventDto, raw));

      expect(error?.property).toBe('days');
    });
  });

  it('não deve exigir endDate na assembleia', async () => {
    const raw = buildRaw({ type: EventType.ASSEMBLY, endDate: undefined });

    expect(await messagesByField(plainToInstance(CreateEventDto, raw))).toEqual({});
  });

  describe('tipo OTHER', () => {
    it('deve aceitar o tipo com endDate', async () => {
      const raw = buildRaw({ type: EventType.OTHER });

      expect(await messagesByField(plainToInstance(CreateEventDto, raw))).toEqual({});
    });

    it('deve aceitar o tipo sem endDate', async () => {
      const raw = buildRaw({ type: EventType.OTHER, endDate: undefined });

      expect(await messagesByField(plainToInstance(CreateEventDto, raw))).toEqual({});
    });

    it('deve aceitar endDate nulo, como a assembleia', async () => {
      const raw = buildRaw({ type: EventType.OTHER, endDate: null });

      expect(await messagesByField(plainToInstance(CreateEventDto, raw))).toEqual({});
    });

    it('deve validar o formato do endDate quando ele vem', async () => {
      const raw = buildRaw({ type: EventType.OTHER, endDate: '25/10/2026' });
      const messages = await messagesByField(plainToInstance(CreateEventDto, raw));

      expect(messages['endDate']).toContain('endDate deve ser uma data no formato AAAA-MM-DD');
    });
  });

  it('deve recusar um tipo fora do enum', async () => {
    const messages = await messagesByField(plainToInstance(CreateEventDto, buildRaw({ type: 'WORKSHOP' })));

    expect(messages['type']).toBeDefined();
  });
});

describe('UpdateEventDto', () => {
  it('deve aceitar a edição sem prazos', async () => {
    expect(await messagesByField(plainToInstance(UpdateEventDto, { title: 'Novo título' }))).toEqual({});
  });

  describe.each(['registrationDeadline', 'paymentDeadline'])('%s', (field) => {
    it('deve aceitar a data no formato AAAA-MM-DD', async () => {
      expect(await messagesByField(plainToInstance(UpdateEventDto, { [field]: '2026-10-12' }))).toEqual({});
    });

    it.each(INVALID_DATES)('deve recusar a data %s, dizendo o formato', async (_case, value) => {
      const messages = await messagesByField(plainToInstance(UpdateEventDto, { [field]: value }));

      expect(messages[field]).toContain(`${field} deve ser uma data no formato AAAA-MM-DD`);
    });
  });
});
