import { ForbiddenException } from '@nestjs/common';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { canManageRole, checkCanManageRole, checkCircuitRole } from './role-policy.util';

function buildUser(role: string): JwtPayload {
  return { sub: 'user-1', email: 'user@example.com', role, circuitId: 'circuit-1', congregationId: null };
}

describe('checkCircuitRole', () => {
  it.each(['CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT'])('deve permitir %s', (role) => {
    expect(() => checkCircuitRole(buildUser(role), 'alterar usuários')).not.toThrow();
  });

  it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT', 'PAPEL_DESCONHECIDO'])('deve negar %s', (role) => {
    expect(() => checkCircuitRole(buildUser(role), 'alterar usuários')).toThrow(
      new ForbiddenException('Apenas papéis do circuito podem alterar usuários'),
    );
  });
});

describe('canManageRole', () => {
  it.each([
    ['CIRCUIT_COORDINATOR', 'CIRCUIT_COORDINATOR', true],
    ['CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT', true],
    ['CIRCUIT_COORDINATOR', 'CONGREGATION_COORDINATOR', true],
    ['CIRCUIT_COORDINATOR', 'CONGREGATION_ASSISTANT', true],
    ['CIRCUIT_ASSISTANT', 'CIRCUIT_COORDINATOR', false],
    ['CIRCUIT_ASSISTANT', 'CIRCUIT_ASSISTANT', true],
    ['CIRCUIT_ASSISTANT', 'CONGREGATION_COORDINATOR', true],
    ['CIRCUIT_ASSISTANT', 'CONGREGATION_ASSISTANT', true],
    ['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT', false],
    ['CONGREGATION_ASSISTANT', 'CONGREGATION_ASSISTANT', false],
  ])('%s administrando %s deve ser %s', (managerRole, targetRole, expected) => {
    expect(canManageRole(managerRole, targetRole)).toBe(expected);
  });

  it('deve lançar ForbiddenException quando o papel do alvo está acima', () => {
    expect(() => checkCanManageRole(buildUser('CIRCUIT_ASSISTANT'), 'CIRCUIT_COORDINATOR')).toThrow(ForbiddenException);
  });
});
