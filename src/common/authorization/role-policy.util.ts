import { ForbiddenException } from '@nestjs/common';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { isCircuitRole } from './circuit-ownership.util';

/**
 * Exige papel de circuito para a ação. Repete no service o `@Roles` do controller: quem chamar o
 * service por outro caminho passa pela mesma conferência.
 */
export function checkCircuitRole(user: JwtPayload, action: string): void {
  if (!isCircuitRole(user.role)) {
    throw new ForbiddenException(`Apenas papéis do circuito podem ${action}`);
  }
}

/**
 * Hierarquia entre contas: o `CIRCUIT_COORDINATOR` administra todas; o `CIRCUIT_ASSISTANT`, todas
 * menos a de `CIRCUIT_COORDINATOR`; papéis de congregação, nenhuma. Vale para o papel que a conta
 * tem e para o que ela receberia: criar ou promover alguém também é administrar aquele papel.
 */
export function canManageRole(managerRole: string, targetRole: string): boolean {
  if (managerRole === 'CIRCUIT_COORDINATOR') {
    return true;
  }

  return managerRole === 'CIRCUIT_ASSISTANT' && targetRole !== 'CIRCUIT_COORDINATOR';
}

export function checkCanManageRole(user: JwtPayload, targetRole: string): void {
  if (!canManageRole(user.role, targetRole)) {
    throw new ForbiddenException('Sem permissão para administrar contas com este papel');
  }
}
