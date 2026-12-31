import { parseRemovalMode, removePersonalData } from './audit-personal-data-removal';

describe('parseRemovalMode', () => {
  it.each([[[]], [['--dry-run']]])('deve simular com %j', (args: string[]) => {
    expect(parseRemovalMode(args, 'production')).toBe('dry-run');
  });

  it('deve gravar só com o nome do ambiente confirmado', () => {
    expect(parseRemovalMode(['--apply', '--confirm=staging'], 'staging')).toBe('apply');
  });

  it.each([
    [['--apply']],
    [['--confirm=production']],
    [['--apply', '--confirm=staging']],
    [['--apply', '--confirm=production', '--dry-run']],
    [['--aply', '--confirm=production']],
  ])('deve recusar %j', (args: string[]) => {
    expect(() => parseRemovalMode(args, 'production')).toThrow('Argumentos inválidos');
  });
});

describe('removePersonalData', () => {
  it('deve trocar só o valor pessoal e guardar o nome dos campos que mudaram', () => {
    const details = {
      oldValues: { id: 'p-1', name: 'Ana', phone: '(11) 99999-0000', observations: null, congregationId: 'c-1' },
      newValues: { id: 'p-1', name: 'Bia', phone: '11999990000', observations: 'alergia', congregationId: 'c-1' },
    };

    expect(removePersonalData('Passenger', details)).toEqual({
      oldValues: { id: 'p-1', name: '[REDACTED]', phone: '[REDACTED]', observations: null, congregationId: 'c-1' },
      newValues: {
        id: 'p-1',
        name: '[REDACTED]',
        phone: '[REDACTED]',
        observations: '[REDACTED]',
        congregationId: 'c-1',
      },
      changedFields: ['name', 'observations'],
    });
  });

  it('deve manter o que não é pessoal, inclusive campo que a gravação nova não conhece', () => {
    const details = { oldValues: null, newValues: { name: 'Vila Mariana', code: '1001', legado: 'x', email: 'a@b.c' } };

    expect(removePersonalData('Congregation', details)?.newValues).toEqual({
      name: 'Vila Mariana',
      code: '1001',
      legado: 'x',
      email: '[REDACTED]',
    });
  });

  it('deve limpar a relação e o ator guardados no registro antigo', () => {
    const details = {
      oldValues: { id: 'ep-1', passenger: { id: 'p-1', name: 'Ana', phone: '11999990000' }, event: { title: 'AC' } },
      newValues: null,
      actor: { userId: 'u-1', email: 'marcos@suoac.test', role: 'CIRCUIT_COORDINATOR' },
    };

    expect(removePersonalData('EventPassenger', details)).toEqual({
      oldValues: {
        id: 'ep-1',
        passenger: { id: 'p-1', name: '[REDACTED]', phone: '[REDACTED]' },
        event: { title: 'AC' },
      },
      newValues: null,
      actor: { userId: 'u-1', email: '[REDACTED]', role: 'CIRCUIT_COORDINATOR' },
    });
  });

  it('deve recusar valor pessoal também em entidade desconhecida', () => {
    expect(removePersonalData('Antiga', { newValues: { name: 'Ana', total: 1 } })).toEqual({
      newValues: { name: '[REDACTED]', total: 1 },
    });
  });

  it('não deve tocar de novo no registro já limpo, nem no que nada tem a remover', () => {
    const cleaned = removePersonalData('User', { oldValues: { name: 'Ana' }, newValues: { name: 'Bia' } });

    expect(cleaned).not.toBeNull();
    expect(removePersonalData('User', cleaned)).toBeNull();
    expect(removePersonalData('Event', { oldValues: { status: 'OPEN' }, newValues: { status: 'CLOSED' } })).toBeNull();
    expect(removePersonalData('Event', null)).toBeNull();
  });
});
