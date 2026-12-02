const WEEKDAYS_PT = [
  'Domingo',
  'Segunda-feira',
  'Terça-feira',
  'Quarta-feira',
  'Quinta-feira',
  'Sexta-feira',
  'Sábado',
];

/** Rótulo do dia do evento: "Dia 2 - Sábado". `date` é meia-noite UTC, como o `@db.Date` guarda. */
export function buildEventDayLabel(dayNumber: number, date: Date): string {
  return `Dia ${dayNumber} - ${WEEKDAYS_PT[date.getUTCDay()]!}`;
}
