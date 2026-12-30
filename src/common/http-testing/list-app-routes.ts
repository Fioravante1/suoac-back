import { type INestApplicationContext, RequestMethod, type Type } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { MetadataScanner, ModulesContainer, Reflector } from '@nestjs/core';
import { getMetadataStorage } from 'class-validator';
import { type AccessPolicy, readDeclaredPolicies, resolveAccessPolicy } from '../../auth/access-policy.util';
import { IS_PUBLIC_KEY } from '../../auth/decorators/public.decorator';

export interface AppRoute {
  /** `MÉTODO /caminho`, como o cliente chama. */
  route: string;
  /** `Controller.metodo`, para achar a rota no código. */
  source: string;
  policy: AccessPolicy;
  /** Campos dos DTOs de corpo e de consulta que recebem id de outro recurso (`@IsUUID`). */
  idFields: string[];
  /** O que há de errado na declaração da política; `null` quando está certa. */
  problem: string | null;
}

const HOW_TO_DECLARE =
  'declare @Public() (sem sessão), @Roles(...) (só estes papéis) ou @AnyRole() (os quatro papéis, com o motivo no PR)';

function joinPath(...parts: string[]): string {
  return `/${parts
    .flatMap((part) => part.split('/'))
    .filter(Boolean)
    .join('/')}`;
}

function toList(path: string | string[] | undefined): string[] {
  return Array.isArray(path) ? path : [path ?? ''];
}

/** Só enxerga o primeiro nível do DTO: id dentro de objeto aninhado não aparece aqui. */
function findIdFields(prototype: object, name: string): string[] {
  const dtos = (Reflect.getMetadata('design:paramtypes', prototype, name) ?? []) as Type<unknown>[];
  const fields = dtos.flatMap((dto) =>
    getMetadataStorage()
      .getTargetValidationMetadatas(dto, '', false, false)
      .flatMap(({ name: rule, propertyName }) => (rule === 'isUuid' ? [propertyName] : [])),
  );

  return [...new Set(fields)].sort();
}

function findPolicyProblem(reflector: Reflector, handler: () => unknown, controller: Type<unknown>): string | null {
  const policy = resolveAccessPolicy(reflector, handler, controller);

  if (policy.kind === 'UNDECLARED') {
    return `sem política de acesso: ${HOW_TO_DECLARE}`;
  }

  if ([handler, controller].some((target) => readDeclaredPolicies(reflector, target).length > 1)) {
    return `mais de uma política no mesmo lugar: ${HOW_TO_DECLARE}`;
  }

  // O `JwtAuthGuard` procura só o `@Public`, no método e na classe: com `@Public` na classe e outra
  // política no método, a rota ficaria sem sessão e recusaria todo mundo.
  const skipsSession = reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, [handler, controller]);

  if (skipsSession && policy.kind !== 'PUBLIC') {
    return 'a classe é @Public() e o método declara outra política: tire o @Public() da classe';
  }

  return null;
}

/**
 * Todas as rotas dos controllers registrados na aplicação, com a política de cada uma. Lê os metadados
 * que o Nest usa para montar as rotas, então rota nova aparece aqui sem ninguém a listar.
 */
export function listAppRoutes(app: INestApplicationContext): AppRoute[] {
  const reflector = app.get(Reflector, { strict: false });
  const scanner = new MetadataScanner();
  const controllers = [...app.get(ModulesContainer, { strict: false }).values()].flatMap((module) =>
    [...module.controllers.values()].flatMap(({ metatype }) => (metatype ? [metatype as Type<unknown>] : [])),
  );

  return [...new Set(controllers)].flatMap((controller) => {
    const prototype = controller.prototype as Record<string, () => unknown>;
    const basePaths = toList(reflector.get<string | string[] | undefined>(PATH_METADATA, controller));

    return scanner.getAllMethodNames(prototype).flatMap((name): AppRoute[] => {
      const handler = prototype[name];
      const method = handler && reflector.get<RequestMethod | undefined>(METHOD_METADATA, handler);

      if (!handler || method === undefined) {
        return [];
      }

      const paths = toList(reflector.get<string | string[] | undefined>(PATH_METADATA, handler));

      return basePaths.flatMap((basePath) =>
        paths.map((path) => ({
          route: `${RequestMethod[method]} ${joinPath(basePath, path)}`,
          source: `${controller.name}.${name}`,
          policy: resolveAccessPolicy(reflector, handler, controller),
          idFields: findIdFields(prototype, name),
          problem: findPolicyProblem(reflector, handler, controller),
        })),
      );
    });
  });
}

/** Uma linha por rota com a política errada, dizendo qual é a rota e o que declarar. */
export function describePolicyProblems(routes: AppRoute[]): string[] {
  return routes.flatMap(({ route, source, problem }) => (problem ? [`${route} (${source}): ${problem}`] : []));
}
