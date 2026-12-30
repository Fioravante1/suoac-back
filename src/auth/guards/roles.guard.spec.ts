import { type ExecutionContext, ForbiddenException, Logger, type Type } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AnyRole } from '../decorators/any-role.decorator';
import { Public } from '../decorators/public.decorator';
import { Roles } from '../decorators/roles.decorator';
import type { JwtPayload } from '../interfaces/jwt-payload.interface';
import { RolesGuard } from './roles.guard';

const ALL_ROLES = ['CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT', 'CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'];

class UndeclaredController {
  undeclared(): void {}

  @Roles()
  emptyRoles(): void {}

  @Roles('CIRCUIT_COORDINATOR')
  restricted(): void {}

  @AnyRole()
  anyRole(): void {}

  @Public()
  open(): void {}

  @AnyRole()
  @Roles('CIRCUIT_COORDINATOR')
  ambiguous(): void {}
}

@Roles('CIRCUIT_COORDINATOR')
class RestrictedController {
  inherited(): void {}

  @AnyRole()
  anyRole(): void {}

  @Public()
  open(): void {}
}

@Public()
class PublicController {
  inherited(): void {}

  @Roles('CIRCUIT_COORDINATOR')
  restricted(): void {}
}

function buildContext(controller: Type<unknown>, method: string, role?: string): ExecutionContext {
  const handler = (controller.prototype as Record<string, () => void>)[method];
  const user: JwtPayload | undefined = role
    ? { sub: 'user-id', email: 'test@example.com', role, circuitId: 'circuit-id', congregationId: null }
    : undefined;

  return {
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
    getHandler: () => handler,
    getClass: () => controller,
  } as unknown as ExecutionContext;
}

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());
  let logError: jest.SpyInstance;

  beforeEach(() => {
    logError = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('rota sem política', () => {
    it.each(['undeclared', 'emptyRoles'])('deve recusar com mensagem genérica: %s', (method) => {
      expect(() => guard.canActivate(buildContext(UndeclaredController, method, 'CIRCUIT_COORDINATOR'))).toThrow(
        new ForbiddenException('Acesso negado'),
      );
    });

    it('deve dizer no log, e só nele, qual é a rota', () => {
      expect(() =>
        guard.canActivate(buildContext(UndeclaredController, 'undeclared', 'CIRCUIT_COORDINATOR')),
      ).toThrow();

      expect(logError).toHaveBeenCalledWith(expect.stringContaining('UndeclaredController.undeclared'));
    });
  });

  describe('@Roles', () => {
    it('deve recusar o papel fora da lista', () => {
      expect(() => guard.canActivate(buildContext(UndeclaredController, 'restricted', 'CIRCUIT_ASSISTANT'))).toThrow(
        ForbiddenException,
      );
    });

    it('deve recusar quando não há usuário na requisição', () => {
      expect(() => guard.canActivate(buildContext(UndeclaredController, 'restricted'))).toThrow(ForbiddenException);
    });

    it('deve permitir o papel da lista', () => {
      expect(guard.canActivate(buildContext(UndeclaredController, 'restricted', 'CIRCUIT_COORDINATOR'))).toBe(true);
    });

    it('deve valer mais que @AnyRole no mesmo método', () => {
      expect(() => guard.canActivate(buildContext(UndeclaredController, 'ambiguous', 'CIRCUIT_ASSISTANT'))).toThrow(
        ForbiddenException,
      );
    });
  });

  describe('@AnyRole', () => {
    it('deve recusar quando não há usuário na requisição', () => {
      expect(() => guard.canActivate(buildContext(UndeclaredController, 'anyRole'))).toThrow(ForbiddenException);
    });

    it.each(ALL_ROLES)('deve permitir %s', (role) => {
      expect(guard.canActivate(buildContext(UndeclaredController, 'anyRole', role))).toBe(true);
    });
  });

  it('deve permitir rota @Public sem usuário', () => {
    expect(guard.canActivate(buildContext(UndeclaredController, 'open'))).toBe(true);
  });

  describe('política na classe', () => {
    it('deve valer para o método que não declara a sua', () => {
      expect(() => guard.canActivate(buildContext(RestrictedController, 'inherited', 'CIRCUIT_ASSISTANT'))).toThrow(
        ForbiddenException,
      );
      expect(guard.canActivate(buildContext(PublicController, 'inherited'))).toBe(true);
    });

    it('deve ceder à do método', () => {
      expect(guard.canActivate(buildContext(RestrictedController, 'anyRole', 'CONGREGATION_ASSISTANT'))).toBe(true);
      expect(guard.canActivate(buildContext(RestrictedController, 'open'))).toBe(true);
      expect(() => guard.canActivate(buildContext(PublicController, 'restricted'))).toThrow(ForbiddenException);
    });
  });
});
