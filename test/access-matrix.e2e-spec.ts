import request from 'supertest';
import { AuditLogService } from '../src/audit-log/audit-log.service';
import type { AccessPolicy } from '../src/auth/access-policy.util';
import { EncryptionService } from '../src/common/encryption/encryption.service';
import { type AppRoute, describePolicyProblems, listAppRoutes } from '../src/common/http-testing/list-app-routes';
import type { UserRole } from '../src/generated/prisma/enums';
import { databaseFingerprint, dropSnapshot, restoreSnapshot, takeSnapshot } from './access-matrix/database-snapshot';
import {
  CIRCUIT_ROLES,
  CONGREGATION_ROLES,
  EVERY_ROLE,
  ID_FIELD_CASES,
  type IdFieldCase,
  ROUTE_CASES,
  type RouteCase,
  type Swap,
} from './access-matrix/routes';
import { accountEmail, FOREIGN_CIRCUIT_MARK, seedScenario, SIBLING_MARK } from './access-matrix/scenario';
import { loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const PASSWORD = 'SenhaForte@123';

type HttpMethod = 'get' | 'post' | 'patch' | 'put' | 'delete';
type Target = Pick<RouteCase, 'route' | 'params' | 'query' | 'body'>;

function isCongregationRole(role: UserRole): boolean {
  return CONGREGATION_ROLES.some((congregationRole) => congregationRole === role);
}

function paramsOf(route: string): string[] {
  return [...route.matchAll(/:(\w+)/g)].flatMap(([, name]) => name ?? []);
}

function rolesOf({ access }: RouteCase): readonly UserRole[] {
  return access === 'PUBLIC' ? EVERY_ROLE : access;
}

function describePolicy(policy: AccessPolicy): string {
  if (policy.kind === 'ANY_ROLE') {
    return [...EVERY_ROLE].sort().join(', ');
  }

  return policy.kind === 'ROLES' ? [...policy.roles].sort().join(', ') : policy.kind;
}

/** Só as rotas com sessão recebem id de recurso; o `:token` das públicas é o próprio segredo. */
const ROUTES_WITH_ID = ROUTE_CASES.filter(({ route, access }) => access !== 'PUBLIC' && paramsOf(route).length > 0);

describe('Matriz de papel e isolamento de todas as rotas (e2e)', () => {
  let ctx: TestAppContext;
  let routes: AppRoute[];
  const tokens = new Map<UserRole, string>();

  // Um cenário só para a suíte: quem grava devolve o banco à cópia tirada aqui, já com as sessões abertas.
  beforeAll(async () => {
    ctx = await createTestApp();
    // A auditoria sem espera ainda estaria gravando quando o cenário é devolvido, e não é o assunto aqui.
    jest.spyOn(ctx.app.get(AuditLogService), 'log').mockResolvedValue(undefined);
    routes = listAppRoutes(ctx.app);

    await truncateAllTables(ctx.prisma);
    await seedScenario(ctx.prisma, {
      passwordHash: await ctx.hashing.hash(PASSWORD),
      encryption: ctx.app.get(EncryptionService),
    });
    for (const role of EVERY_ROLE) {
      tokens.set(role, (await loginAs(ctx.app, accountEmail(role), PASSWORD)).accessToken);
    }
    await takeSnapshot(ctx.prisma);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await dropSnapshot(ctx.prisma);
    await ctx.close();
  });

  function send({ route, params = {}, query, body }: Target, role?: UserRole): request.Test {
    const [method = '', template = ''] = route.split(' ');
    const path = template.replace(/:(\w+)/g, (_match, name: string) => params[name] ?? `faltou-${name}`);
    const pending = request(ctx.app.getHttpServer())[method.toLowerCase() as HttpMethod](path);

    if (query) {
      void pending.query(query);
    }
    if (role) {
      void pending.set('Authorization', `Bearer ${tokens.get(role)}`);
    }

    return body ? pending.send(body) : pending;
  }

  /** Nem o corpo de uma resposta permitida pode trazer nome de recurso alheio. */
  function expectNoForeignData({ text }: request.Response, role: UserRole): void {
    // PDF e planilha chegam sem texto; o recorte deles é o mesmo da consulta em JSON.
    const content = text ?? '';

    expect(content).not.toContain(FOREIGN_CIRCUIT_MARK);
    if (isCongregationRole(role)) {
      expect(content).not.toContain(SIBLING_MARK);
    }
  }

  async function expectRefusal(target: Target, status: number, role?: UserRole): Promise<void> {
    const before = await databaseFingerprint(ctx.prisma);
    const response = await send(target, role);

    expect({ role, status: response.status }).toEqual({ role, status });
    expect(await databaseFingerprint(ctx.prisma)).toBe(before);
  }

  describe('cobertura', () => {
    it('toda rota da aplicação está na matriz, e a matriz não tem rota que não existe', () => {
      const covered = ROUTE_CASES.map(({ route }) => route);
      const existing = routes.map(({ route }) => route);
      const missing = routes
        .filter(({ route }) => !covered.includes(route))
        .map(({ route, source }) => `${route} (${source}): inclua a rota em ROUTE_CASES, test/access-matrix/routes.ts`);

      expect(missing).toEqual([]);
      expect(covered.filter((route) => !existing.includes(route))).toEqual([]);
      expect(new Set(covered).size).toBe(covered.length);
    });

    it('o caminho lido dos controllers é o que a aplicação atende', () => {
      const server = ctx.app.getHttpAdapter().getInstance();
      const unknown = routes.filter(({ route }) => {
        const [method = '', url = ''] = route.split(' ');
        return !server.hasRoute({ method: method, url });
      });

      expect(unknown).toEqual([]);
    });

    it('a política declarada em cada rota é a da matriz', () => {
      expect(describePolicyProblems(routes)).toEqual([]);

      const declared = routes.map(({ route, policy }) => ({ route, access: describePolicy(policy) }));
      const expected = ROUTE_CASES.map(({ route, access }) => ({
        route,
        access: access === 'PUBLIC' ? access : [...access].sort().join(', '),
      }));
      const byRoute = (a: { route: string }, b: { route: string }): number => a.route.localeCompare(b.route);

      expect(declared.sort(byRoute)).toEqual(expected.sort(byRoute));
    });

    it('cada id do caminho tem um caso com recurso de outro circuito', () => {
      const missing = ROUTES_WITH_ID.flatMap(({ route, otherCircuit = [] }) =>
        paramsOf(route)
          .filter((name) => !otherCircuit.some(({ params }) => name in params))
          .map((name) => `${route}: falta :${name} em otherCircuit`),
      );

      expect(missing).toEqual([]);
    });

    it('toda rota com id aberta à congregação tem um caso com recurso de outra congregação', () => {
      const missing = ROUTES_WITH_ID.filter((routeCase) => rolesOf(routeCase).some(isCongregationRole))
        .filter(({ otherCongregation }) => !otherCongregation?.length)
        .map(({ route }) => `${route}: falta otherCongregation`);

      expect(missing).toEqual([]);
    });

    it('todo id recebido no corpo ou na consulta tem um caso com dono errado', () => {
      const covered = new Set(ID_FIELD_CASES.map(({ route, field }) => `${route}: ${field}`));
      const missing = routes
        .flatMap(({ route, idFields }) => idFields.map((field) => `${route}: ${field}`))
        .filter((entry) => !covered.has(entry));

      expect(missing).toEqual([]);
    });
  });

  // ── Papel ──────────────────────────────────────────────────────
  describe.each(ROUTE_CASES)('$route', (routeCase) => {
    const { access, status } = routeCase;
    const allowedRoles = rolesOf(routeCase);
    const deniedRoles = EVERY_ROLE.filter((role) => !allowedRoles.includes(role));
    const isRead = routeCase.route.startsWith('GET ');

    if (access === 'PUBLIC') {
      it('atende sem sessão', async () => {
        const response = await send(routeCase);

        expect(response.status).toBe(status);
      });
    } else {
      it('responde 401 sem sessão', async () => {
        await expectRefusal(routeCase, 401);
      });
    }

    if (deniedRoles.length > 0) {
      it.each(deniedRoles)('responde 403 a %s, sem gravar nada', async (role) => {
        await expectRefusal(routeCase, 403, role);
      });
    }

    it.each(allowedRoles)('atende %s', async (role) => {
      const response = await send(routeCase, role);

      if (!isRead) {
        await restoreSnapshot(ctx.prisma);
      }

      const outcome = status === undefined && response.ok ? 'atendido' : response.status;
      expect({ outcome, body: outcome === (status ?? 'atendido') ? null : response.text }).toEqual({
        outcome: status ?? 'atendido',
        body: null,
      });
      expectNoForeignData(response, role);
    });
  });

  // ── Isolamento pelos ids do caminho ────────────────────────────
  describe('recurso alheio no caminho', () => {
    type SwapCase = { name: string; target: Target; swap: Swap; roles: readonly UserRole[] };

    function buildSwapCases(
      owner: string,
      routeCase: RouteCase,
      swaps: readonly Swap[],
      roles: UserRole[],
    ): SwapCase[] {
      return swaps.map((swap) => ({
        name: `${routeCase.route}: ${Object.keys(swap.params).join(', ')} de ${owner}`,
        target: { ...routeCase, params: { ...routeCase.params, ...swap.params } },
        swap,
        roles,
      }));
    }

    const cases = ROUTES_WITH_ID.flatMap((routeCase) => {
      const { otherCircuit = [], otherCongregation = [] } = routeCase;
      const roles = [...rolesOf(routeCase)];
      const siblingSwaps = typeof otherCongregation === 'string' ? [] : otherCongregation;

      return [
        ...buildSwapCases('outro circuito', routeCase, otherCircuit, roles),
        ...buildSwapCases('outra congregação', routeCase, siblingSwaps, roles.filter(isCongregationRole)),
      ];
    });

    it.each(cases)('recusa $name', async ({ target, swap, roles }) => {
      for (const role of roles) {
        const status = isCongregationRole(role) ? (swap.congregationStatus ?? swap.status) : swap.status;
        await expectRefusal(target, status, role);
      }
    });
  });

  // ── Isolamento pelos ids do corpo e da consulta ────────────────
  describe('recurso alheio no corpo ou na consulta', () => {
    function rolesFor({ route, owner }: IdFieldCase): UserRole[] {
      const candidates: readonly UserRole[] = owner === 'OTHER_CIRCUIT' ? CIRCUIT_ROLES : CONGREGATION_ROLES;
      const routeCase = ROUTE_CASES.find((entry) => entry.route === route);

      return candidates.filter((role) => routeCase && rolesOf(routeCase).includes(role));
    }

    it.each(ID_FIELD_CASES)('$route: $field de $owner responde $status', async (fieldCase) => {
      const roles = rolesFor(fieldCase);
      expect(roles).not.toHaveLength(0);

      for (const role of roles) {
        await expectRefusal(fieldCase, fieldCase.status, role);
        expectNoForeignData(await send(fieldCase, role), role);
      }
    });
  });
});
