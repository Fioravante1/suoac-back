import type { OpenAPIObject } from '@nestjs/swagger';
import { findResponseMismatches, readOpenApiContract } from './openapi-contract';

const contract: OpenAPIObject = {
  openapi: '3.0.0',
  info: { title: 'Exemplo', version: '1' },
  paths: {
    '/trips/{id}': {
      get: {
        responses: {
          200: { description: '', content: { 'application/json': { schema: { $ref: '#/components/schemas/Trip' } } } },
          default: {
            description: '',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Failure' } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Trip: {
        type: 'object',
        required: ['id', 'status', 'startsAt', 'cancelledAt', 'seat', 'days'],
        properties: {
          id: { type: 'string' },
          status: { allOf: [{ $ref: '#/components/schemas/TripStatus' }] },
          startsAt: { type: 'string', format: 'date-time' },
          cancelledAt: { type: 'string', format: 'date-time', nullable: true },
          seat: { type: 'object', nullable: true, allOf: [{ $ref: '#/components/schemas/Seat' }] },
          days: { type: 'array', items: { type: 'integer' } },
          note: { type: 'string' },
        },
      },
      TripStatus: { type: 'string', enum: ['OPEN', 'CLOSED'] },
      Seat: { type: 'object', required: ['number'], properties: { number: { type: 'number' } } },
      Failure: {
        type: 'object',
        required: ['message'],
        properties: { message: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] } },
      },
    },
  },
};

const trip = {
  id: 'a',
  status: 'OPEN',
  startsAt: '2026-10-12T00:00:00.000Z',
  cancelledAt: null,
  seat: { number: 4 },
  days: [1, 2],
};

function check(body: unknown, statusCode = 200): string[] {
  return findResponseMismatches(contract, { method: 'GET', routePath: '/trips/:id', statusCode, body });
}

describe('findResponseMismatches', () => {
  it('aceita a resposta que o contrato descreve, com nulos e opcionais', () => {
    expect(check(trip)).toEqual([]);
    expect(check({ ...trip, cancelledAt: '2026-10-12T00:00:00.000Z', seat: null, note: 'x' })).toEqual([]);
  });

  it.each([
    ['campo obrigatório ausente', { ...trip, id: undefined }, 'body.id: o contrato diz string'],
    ['campo a mais', { ...trip, secret: 1 }, 'body.secret: não está no contrato'],
    ['nulo onde não se espera', { ...trip, startsAt: null }, 'body.startsAt: o contrato diz string'],
    ['valor fora da lista', { ...trip, status: 'LOST' }, 'body.status: valor fora da lista'],
    ['data fora do formato', { ...trip, startsAt: '2026-10-12' }, 'body.startsAt: não é um instante'],
    ['campo errado dentro de objeto', { ...trip, seat: { number: '4' } }, 'body.seat.number: o contrato diz number'],
    ['item errado na lista', { ...trip, days: [1, 'x'] }, 'body.days[1]: o contrato diz integer'],
  ])('acusa %s', (_case, body, expected) => {
    expect(check(body)).toEqual([expect.stringContaining(expected)]);
  });

  it('acusa a chave obrigatória que não veio', () => {
    const { id: _id, ...withoutId } = trip;

    expect(check(withoutId)).toEqual([expect.stringContaining('body.id: falta na resposta')]);
  });

  it('compara o erro sem descrição própria com a resposta padrão', () => {
    expect(check({ message: 'Não encontrado' }, 404)).toEqual([]);
    expect(check({ message: ['a', 'b'] }, 400)).toEqual([]);
    expect(check({ message: 1 }, 404)).toEqual([expect.stringContaining('body.message')]);
  });

  it('acusa status de sucesso e rota que o contrato não tem', () => {
    expect(check(trip, 201)).toEqual([expect.stringContaining('status fora do contrato')]);
    expect(
      findResponseMismatches(contract, { method: 'POST', routePath: '/trips/:id', statusCode: 200, body: trip }),
    ).toEqual([expect.stringContaining('rota fora do contrato')]);
  });
});

/** Assuntos cujas respostas já estão no contrato. Assunto novo descrito entra aqui e não volta a sair. */
const DESCRIBED_TAGS = ['Auth', 'Users', 'Events', 'EventDays', 'EventPassengers'];

describe('docs/openapi.json', () => {
  const operations = Object.entries(readOpenApiContract().paths).flatMap(([path, item]) =>
    Object.entries(item).map(([method, operation]) => ({
      route: `${method.toUpperCase()} ${path}`,
      operation: operation as { tags?: string[]; responses: Record<string, unknown> },
    })),
  );

  it('toda rota descreve o corpo de erro', () => {
    const missing = operations.filter(
      ({ operation }) => !JSON.stringify(operation.responses['default'] ?? null).includes('schemas/ErrorResponse'),
    );

    expect(operations.length).toBeGreaterThan(0);
    expect(missing.map(({ route }) => route)).toEqual([]);
  });

  it('sessão, eventos e inscritos não têm resposta genérica, que vira tipo vazio no front', () => {
    const generic = operations
      .filter(({ operation }) => operation.tags?.some((tag) => DESCRIBED_TAGS.includes(tag)))
      .filter(({ operation }) => JSON.stringify(operation.responses).includes('{"type":"object"}'));

    expect(generic.map(({ route }) => route)).toEqual([]);
  });
});
