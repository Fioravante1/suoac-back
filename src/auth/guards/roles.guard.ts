import { CanActivate, ExecutionContext, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { resolveAccessPolicy } from '../access-policy.util';
import type { JwtPayload } from '../interfaces/jwt-payload.interface';

/** Aplica a política de acesso da rota (`@Public`, `@Roles` ou `@AnyRole`). Sem política, recusa. */
@Injectable()
export class RolesGuard implements CanActivate {
  private readonly logger = new Logger(RolesGuard.name);

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const policy = resolveAccessPolicy(this.reflector, context.getHandler(), context.getClass());

    if (policy.kind === 'PUBLIC') {
      return true;
    }

    if (policy.kind === 'UNDECLARED') {
      this.logger.error(
        `Rota sem política de acesso — ${context.getClass().name}.${context.getHandler().name}: declare @Public, @Roles ou @AnyRole`,
      );
      throw new ForbiddenException('Acesso negado');
    }

    const request = context.switchToHttp().getRequest<FastifyRequest & { user?: JwtPayload }>();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException('Acesso negado');
    }

    if (policy.kind === 'ROLES' && !policy.roles.includes(user.role)) {
      throw new ForbiddenException('Acesso negado — permissao insuficiente');
    }

    return true;
  }
}
