import { Prisma } from '../generated/prisma/client';
import { buildAuditDetails } from './audit-details.util';

const PASSENGER = {
  id: 'p-1',
  name: 'Ana Souza',
  rgEncrypted: 'cifra-1',
  rgHash: 'hash-1',
  phone: '11999990000',
  observations: 'usa cadeira de rodas',
  congregationId: 'cong-1',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

describe('buildAuditDetails', () => {
  it('deve gravar só o que não é pessoal, com data e decimal em texto', () => {
    expect(buildAuditDetails('Passenger', { newValues: PASSENGER })).toEqual({
      oldValues: null,
      newValues: { id: 'p-1', congregationId: 'cong-1', createdAt: '2026-01-01T00:00:00.000Z' },
    });
    expect(buildAuditDetails('Refund', { oldValues: { amount: new Prisma.Decimal('12.50') } })).toEqual({
      oldValues: { amount: '12.5' },
      newValues: null,
    });
  });

  it('deve dizer que o campo pessoal mudou, sem o valor', () => {
    const newValues = { ...PASSENGER, name: 'Ana Lima', phone: null, rgEncrypted: 'cifra-2', updatedAt: new Date() };

    const details = buildAuditDetails('Passenger', { oldValues: PASSENGER, newValues });

    expect(details.changedFields).toEqual(['name', 'phone']);
    expect(JSON.stringify(details)).not.toMatch(/Ana|1199999|cifra|hash-1|cadeira/);
  });

  it('não deve acusar mudança no celular que só trocou de máscara', () => {
    const details = buildAuditDetails('User', {
      oldValues: { phone: '(11) 99999-0000' },
      newValues: { phone: '11999990000' },
    });

    expect(details.changedFields).toEqual([]);
  });

  it('não deve acusar mudança em campo presente num lado só', () => {
    const details = buildAuditDetails('EventPassengerDay', {
      oldValues: { seatNumber: 1 },
      newValues: { seatNumber: 2, eventDayId: 'd-1' },
    });

    expect(details.changedFields).toEqual(['seatNumber']);
  });

  it('deve descartar relação sem regra, mesmo que a consulta a traga junto', () => {
    // Atribuição por variável: é assim que um `include` a mais chega, sem o compilador reclamar.
    const enrollment = { id: 'ep-1', passenger: PASSENGER, observations: 'texto livre' };

    expect(buildAuditDetails('EventPassenger', { oldValues: enrollment }).oldValues).toEqual({ id: 'ep-1' });
  });

  it('deve filtrar o registro relacionado pelas regras dele', () => {
    const bus = { id: 'b-1', number: 1, capacity: 46, driver: 'João', updatedAt: new Date() };

    expect(buildAuditDetails('Event', { oldValues: { status: 'DRAFT', buses: [bus] } }).oldValues).toEqual({
      status: 'DRAFT',
      buses: [{ id: 'b-1', number: 1, capacity: 46 }],
    });
  });

  it('deve descartar objeto solto num campo de valor simples', () => {
    expect(buildAuditDetails('Event', { newValues: { title: { name: 'Ana' } } }).newValues).toEqual({});
  });

  it.each([
    ['User', ['name', 'email', 'phone', 'passwordHash']],
    ['Passenger', ['name', 'rgHash', 'rgEncrypted', 'phone', 'observations']],
    ['Invitation', ['name', 'email', 'phone', 'declineReason', 'tokenHash']],
    ['Congregation', ['email']],
    ['Event', ['observations']],
    ['EventPassenger', ['observations', 'exemptionReason']],
    ['Payment', ['observations']],
    ['Refund', ['observations']],
    ['Expense', ['observations', 'description']],
  ] as const)('nunca deve gravar o valor dos campos pessoais de %s', (entity, fields) => {
    const values = Object.fromEntries(fields.map((field) => [field, 'segredo']));

    expect(JSON.stringify(buildAuditDetails(entity, { oldValues: values, newValues: values }))).not.toContain(
      'segredo',
    );
  });
});
