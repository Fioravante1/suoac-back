import type { EventDayOccupancyResponse } from '../buses/interfaces/event-occupancy-response.interface';
import { buildOverviewAlerts, type OverviewAlertsInput } from './event-overview-alerts.util';
import type { OverviewCongregationRow } from './interfaces/event-overview-response.interface';

const DEADLINE = new Date('2026-10-13T02:59:59.999Z'); // fim de 12/10 em São Paulo
const LONG_BEFORE_DEADLINE = new Date('2026-09-01T12:00:00Z');

function buildDay(overrides: Partial<EventDayOccupancyResponse> = {}): EventDayOccupancyResponse {
  return {
    eventDayId: 'day-1',
    date: new Date('2026-11-01T00:00:00Z'),
    label: 'Dia 1',
    status: 'ACTIVE',
    departureTime: '06:30',
    returnTime: '18:00',
    passengers: 0,
    capacity: 0,
    occupied: 0,
    free: 0,
    withoutSeat: 0,
    buses: [],
    ...overrides,
  };
}

function buildRow(name: string, overrides: Partial<OverviewCongregationRow> = {}): OverviewCongregationRow {
  return {
    congregationId: `id-${name}`,
    name,
    passengers: 10,
    totalExpected: '400.00',
    totalReceived: '400.00',
    paidPercentage: 100,
    listStatus: 'FINALIZED',
    ...overrides,
  };
}

/** Sem pendências: cada teste acrescenta só a que verifica. */
function buildInput(overrides: Partial<OverviewAlertsInput> = {}): OverviewAlertsInput {
  return {
    event: { status: 'OPEN', registrationDeadline: DEADLINE },
    days: [],
    congregations: [],
    pendingListsCount: 0,
    pendingPayments: { count: 0, amount: '0.00' },
    now: LONG_BEFORE_DEADLINE,
    ...overrides,
  };
}

describe('buildOverviewAlerts', () => {
  it('deve devolver lista vazia sem pendências', () => {
    const days = [buildDay({ capacity: 46, occupied: 10, free: 36, passengers: 10 })];

    expect(buildOverviewAlerts(buildInput({ days, congregations: [buildRow('Central')] }))).toEqual([]);
  });

  it('deve devolver os seis tipos na ordem do desenho', () => {
    const alerts = buildOverviewAlerts(
      buildInput({
        days: [buildDay({ capacity: 46, occupied: 46, passengers: 48, withoutSeat: 2 })],
        congregations: [
          buildRow('São José', { paidPercentage: 45, totalReceived: '180.00' }),
          buildRow('Cidade Alta', { passengers: 0, paidPercentage: null }),
        ],
        pendingListsCount: 6,
        pendingPayments: { count: 3, amount: '120.00' },
        now: new Date('2026-10-07T12:00:00Z'),
      }),
    );

    expect(alerts).toEqual([
      {
        type: 'PASSENGERS_WITHOUT_SEAT',
        severity: 'critical',
        eventDayId: 'day-1',
        dayLabel: 'Dia 1',
        withoutSeat: 2,
      },
      {
        type: 'DAY_CAPACITY',
        severity: 'critical',
        eventDayId: 'day-1',
        dayLabel: 'Dia 1',
        occupied: 46,
        capacity: 46,
        free: 0,
        percentage: 100,
      },
      {
        type: 'CONGREGATION_WITHOUT_PASSENGERS',
        severity: 'warning',
        count: 1,
        congregations: [{ congregationId: 'id-Cidade Alta', name: 'Cidade Alta' }],
      },
      {
        type: 'REGISTRATION_DEADLINE',
        severity: 'warning',
        registrationDeadline: DEADLINE,
        daysRemaining: 5,
        pendingListsCount: 6,
      },
      {
        type: 'LOWEST_PAYMENT',
        severity: 'warning',
        congregationId: 'id-São José',
        name: 'São José',
        paidPercentage: 45,
        pendingAmount: '220.00',
      },
      { type: 'PENDING_PAYMENTS', severity: 'warning', count: 3, amount: '120.00' },
    ]);
  });

  describe('ocupação do dia', () => {
    it.each([
      { occupied: 799, expected: [] },
      { occupied: 800, expected: [{ severity: 'warning', percentage: 80 }] },
      { occupied: 949, expected: [{ severity: 'warning', percentage: 94 }] },
      { occupied: 950, expected: [{ severity: 'critical', percentage: 95 }] },
    ])('deve classificar $occupied de 1000 lugares', ({ occupied, expected }) => {
      const days = [buildDay({ capacity: 1000, occupied, free: 1000 - occupied, passengers: occupied })];

      expect(buildOverviewAlerts(buildInput({ days }))).toEqual(
        expected.map((alert) => expect.objectContaining(alert) as unknown),
      );
    });

    it('deve avisar só quem está sem poltrona quando o dia não tem ônibus', () => {
      const alerts = buildOverviewAlerts(buildInput({ days: [buildDay({ passengers: 5, withoutSeat: 5 })] }));

      expect(alerts.map(({ type }) => type)).toEqual(['PASSENGERS_WITHOUT_SEAT']);
    });

    it('deve ignorar dia cancelado', () => {
      const days = [buildDay({ status: 'CANCELLED', capacity: 46, free: 46, passengers: 5, withoutSeat: 5 })];

      expect(buildOverviewAlerts(buildInput({ days }))).toEqual([]);
    });
  });

  it('deve agrupar num único aviso as congregações sem inscritos', () => {
    const congregations = ['Alfa', 'Beta'].map((name) => buildRow(name, { passengers: 0, paidPercentage: null }));

    expect(buildOverviewAlerts(buildInput({ congregations }))).toEqual([
      expect.objectContaining({
        count: 2,
        congregations: [
          { congregationId: 'id-Alfa', name: 'Alfa' },
          { congregationId: 'id-Beta', name: 'Beta' },
        ],
      }),
    ]);
  });

  describe('prazo das inscrições', () => {
    it.each([
      ['8 dias antes, sem aviso', '2026-10-04T12:00:00Z', []],
      ['7 dias antes', '2026-10-05T12:00:00Z', [7]],
      ['no último minuto', '2026-10-13T02:59:00Z', [0]],
      ['depois do prazo, sem aviso', '2026-10-13T03:00:00Z', []],
    ])('deve considerar %s', (_case, now, expected) => {
      const alerts = buildOverviewAlerts(buildInput({ now: new Date(now) }));

      expect(alerts).toEqual(expected.map((daysRemaining) => expect.objectContaining({ daysRemaining }) as unknown));
    });

    it('deve omitir o aviso quando as inscrições foram encerradas antes do prazo', () => {
      const event = { status: 'CLOSED' as const, registrationDeadline: DEADLINE };

      expect(buildOverviewAlerts(buildInput({ event, now: new Date('2026-10-07T12:00:00Z') }))).toEqual([]);
    });
  });

  it('deve escolher, no empate do menor percentual, a primeira do ranking', () => {
    const congregations = [
      buildRow('Zeta', { paidPercentage: 80 }),
      buildRow('Alfa', { paidPercentage: 10 }),
      buildRow('Beta', { paidPercentage: 10 }),
    ];

    expect(buildOverviewAlerts(buildInput({ congregations }))).toEqual([
      expect.objectContaining({ type: 'LOWEST_PAYMENT', name: 'Alfa' }),
    ]);
  });
});
