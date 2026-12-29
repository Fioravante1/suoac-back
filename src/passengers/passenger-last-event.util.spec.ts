import { mockDeep, mockReset } from 'jest-mock-extended';
import type { PrismaClient } from '../generated/prisma/client';
import { findLastEventsByPassengerIds } from './passenger-last-event.util';

describe('findLastEventsByPassengerIds', () => {
  const prismaMock = mockDeep<PrismaClient>();

  beforeEach(() => {
    mockReset(prismaMock);
  });

  it('deve indexar o último evento por passageiro, com o título composto', async () => {
    prismaMock.$queryRaw.mockResolvedValue([
      { passengerId: 'p1', id: 'e2', title: 'Fé', type: 'REGIONAL_CONVENTION', startDate: '2026-08-10' },
      { passengerId: 'p2', id: 'e1', title: 'Fé', type: 'ASSEMBLY', startDate: '2025-03-01' },
    ]);

    const result = await findLastEventsByPassengerIds(prismaMock, ['p1', 'p2', 'p3'], 'atual');

    expect(Object.fromEntries(result)).toEqual({
      p1: { id: 'e2', title: 'Congresso Fé', startDate: '2026-08-10' },
      p2: { id: 'e1', title: 'Assembleia Fé', startDate: '2025-03-01' },
    });
  });

  it('deve excluir da consulta o evento informado e os cancelados', async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);

    await findLastEventsByPassengerIds(prismaMock, ['p1'], 'atual');

    const [sql, ...values] = prismaMock.$queryRaw.mock.calls[0]!;

    expect((sql as TemplateStringsArray).join('?')).toContain('event.id <> ?::uuid');
    expect((sql as TemplateStringsArray).join('?')).toContain("event.status <> 'CANCELLED'");
    expect(values).toEqual([['p1'], 'atual']);
  });

  it('deve escolher o evento de início mais recente, com desempate por id', async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);

    await findLastEventsByPassengerIds(prismaMock, ['p1'], 'atual');

    const [sql] = prismaMock.$queryRaw.mock.calls[0]!;
    const query = (sql as TemplateStringsArray).join('?');

    expect(query).toContain('MIN(event_days.date) AS start_date');
    expect(query).toContain('ORDER BY enrollment.passenger_id, first_day.start_date DESC, event.id DESC');
  });

  it('deve buscar todos os passageiros numa única consulta', async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);

    await findLastEventsByPassengerIds(prismaMock, ['p1', 'p2'], 'atual');

    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('não deve consultar o banco sem passageiros', async () => {
    await expect(findLastEventsByPassengerIds(prismaMock, [], 'atual')).resolves.toEqual(new Map());
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
  });
});
