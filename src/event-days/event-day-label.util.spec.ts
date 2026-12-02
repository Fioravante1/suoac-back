import { buildEventDayLabel } from './event-day-label.util';

describe('buildEventDayLabel', () => {
  it('deve compor o número do dia com o dia da semana', () => {
    expect(buildEventDayLabel(2, new Date('2026-07-11T00:00:00Z'))).toBe('Dia 2 - Sábado');
  });

  it('deve usar o dia da semana em UTC, que é como a data do evento é guardada', () => {
    expect(buildEventDayLabel(1, new Date('2026-07-12T00:00:00Z'))).toBe('Dia 1 - Domingo');
  });
});
