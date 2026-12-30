import type { Type } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { ANY_ROLE_KEY } from './decorators/any-role.decorator';
import { IS_PUBLIC_KEY } from './decorators/public.decorator';
import { ROLES_KEY } from './decorators/roles.decorator';

export type AccessPolicy =
  | { kind: 'PUBLIC' }
  | { kind: 'ANY_ROLE' }
  | { kind: 'ROLES'; roles: string[] }
  | { kind: 'UNDECLARED' };

type PolicyTarget = Parameters<Reflector['get']>[1];

/** Políticas declaradas num só lugar (método ou classe), da mais restrita para a mais aberta. */
export function readDeclaredPolicies(reflector: Reflector, target: PolicyTarget): AccessPolicy[] {
  const roles = reflector.get<string[] | undefined>(ROLES_KEY, target);
  const isAnyRole = reflector.get<boolean | undefined>(ANY_ROLE_KEY, target);
  const isPublic = reflector.get<boolean | undefined>(IS_PUBLIC_KEY, target);

  return [
    // `@Roles()` sem papel não diz quem entra: conta como política ausente.
    ...(roles ? [roles.length > 0 ? ({ kind: 'ROLES', roles } as const) : ({ kind: 'UNDECLARED' } as const)] : []),
    ...(isAnyRole ? [{ kind: 'ANY_ROLE' } as const] : []),
    ...(isPublic ? [{ kind: 'PUBLIC' } as const] : []),
  ];
}

/**
 * Política que vale para a rota: a do método, ou a da classe quando o método não declara nenhuma. Com
 * mais de uma no mesmo lugar, vale a mais restrita.
 */
export function resolveAccessPolicy(
  reflector: Reflector,
  handler: PolicyTarget,
  controller: Type<unknown>,
): AccessPolicy {
  const [policy] = [...readDeclaredPolicies(reflector, handler), ...readDeclaredPolicies(reflector, controller)];

  return policy ?? { kind: 'UNDECLARED' };
}
