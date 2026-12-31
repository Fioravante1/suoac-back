import request from 'supertest';
import { EncryptionService } from '../src/common/encryption/encryption.service';
import type { UserRole } from '../src/generated/prisma/enums';
import { InvitationsService } from '../src/invitations/invitations.service';
import { databaseFingerprint, dropSnapshot, restoreSnapshot, takeSnapshot } from './access-matrix/database-snapshot';
import { EVERY_ROLE, ROUTE_CASES, type RouteCase } from './access-matrix/routes';
import { accountEmail, OWN, seedScenario } from './access-matrix/scenario';
import { loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const PASSWORD = 'SenhaForte@123';

type HttpMethod = 'get' | 'post' | 'patch' | 'delete';
type Call = Pick<RouteCase, 'route' | 'params' | 'query' | 'body'> & { role?: UserRole };

/** Em todo valor pessoal do cenário e dos envios: achá-lo na auditoria é dado pessoal gravado. */
const PERSONAL_MARK = 'Fulano';
const PERSONAL_PHONE = '11955554444';
const PERSONAL_RG = '9876543';
const PERSONAL_VALUES = [PERSONAL_MARK, PERSONAL_PHONE, PERSONAL_RG, 'fulano', '@suoac.test'];

/** Não gravam nada de negócio: encerrar a própria sessão e conferir a planilha antes de importar. */
const ROUTES_WITHOUT_AUDIT = ['POST /auth/logout', 'POST /events/:eventId/passenger-imports/preview'];

/** Campos pessoais que o corpo da matriz de acesso não traz. */
const PERSONAL_BODIES: Record<string, object> = {
  'POST /circuits/:circuitId/users': { name: 'Fulano Novo', email: 'fulano.novo@suoac.test', phone: PERSONAL_PHONE },
  'PATCH /users/me': { name: 'Fulano Trocado', phone: PERSONAL_PHONE },
  'PATCH /users/:id': { name: 'Fulano Trocado', phone: PERSONAL_PHONE },
  'POST /circuits/:circuitId/congregations': { email: 'fulano.cong@suoac.test' },
  'PATCH /congregations/:id': { email: 'fulano.cong@suoac.test' },
  'POST /circuits/:circuitId/events': { observations: 'Falar com Fulano' },
  'PATCH /events/:id': { observations: 'Falar com Fulano' },
  'POST /congregations/:congregationId/passengers': {
    name: 'Fulano Novo',
    rg: PERSONAL_RG,
    phone: PERSONAL_PHONE,
    observations: 'Fulano usa bengala',
  },
  'PATCH /passengers/:id': { name: 'Fulano Trocado', phone: PERSONAL_PHONE, observations: 'Fulano usa bengala' },
  'POST /events/:eventId/passenger-imports': { rows: [{ line: 1, name: 'Fulano Importado', rg: PERSONAL_RG }] },
  'POST /event-passengers/:eventPassengerId/payments': { observations: 'Fulano pagou' },
  'POST /events/:eventId/refunds': { observations: 'Devolvido a Fulano' },
  'POST /events/:eventId/expenses': { description: 'Reembolso de Fulano', observations: 'Fulano adiantou' },
  'PATCH /expenses/:id': { description: 'Reembolso de Fulano', observations: 'Fulano adiantou' },
};

const WRITE_ROUTES = ROUTE_CASES.filter(
  ({ route, access, status }) => !route.startsWith('GET ') && access !== 'PUBLIC' && status === undefined,
);
const AUDITED_ROUTES = WRITE_ROUTES.filter(({ route }) => !ROUTES_WITHOUT_AUDIT.includes(route)).map((routeCase) => ({
  route: routeCase.route,
  params: routeCase.params,
  body: { ...routeCase.body, ...PERSONAL_BODIES[routeCase.route] },
  role: routeCase.access[0] as UserRole,
}));

/** Rotas que devolvem arquivo. */
const EXPORT_ROUTES = ROUTE_CASES.filter(({ route }) => /^GET .*(\/export|\.pdf|\.xlsx)/.test(route)).map(
  ({ route, params, query, access }) => ({ route, params, query, role: access[0] as UserRole }),
);

describe('Auditoria na mesma transação da escrita (e2e)', () => {
  let ctx: TestAppContext;
  const tokens = new Map<UserRole, string>();

  beforeAll(async () => {
    ctx = await createTestApp();
    await truncateAllTables(ctx.prisma);
    await seedScenario(ctx.prisma, {
      passwordHash: await ctx.hashing.hash(PASSWORD),
      encryption: ctx.app.get(EncryptionService),
    });
    // O cenário da matriz só tem nomes; aqui interessam os outros campos pessoais, já gravados antes da escrita.
    await ctx.prisma.passenger.updateMany({
      data: { name: 'Fulano Passageiro', phone: PERSONAL_PHONE, observations: 'Fulano é alérgico' },
    });
    await ctx.prisma.user.updateMany({ data: { name: 'Fulano da Conta', phone: PERSONAL_PHONE } });
    await ctx.prisma.event.updateMany({ data: { observations: 'Falar com Fulano da Silva' } });
    await ctx.prisma.eventPassenger.updateMany({ data: { observations: 'Fulano vai na frente' } });
    await ctx.prisma.payment.updateMany({ data: { observations: 'Fulano pagou antes' } });
    await ctx.prisma.refund.updateMany({ data: { observations: 'Devolvido a Fulano' } });
    await ctx.prisma.expense.updateMany({ data: { description: 'Lanche de Fulano', observations: 'Fulano comprou' } });
    await ctx.prisma.congregation.updateMany({
      where: { id: OWN.ownCongregation },
      data: { email: 'fulano@suoac.test' },
    });

    for (const role of EVERY_ROLE) {
      tokens.set(role, (await loginAs(ctx.app, accountEmail(role), PASSWORD)).accessToken);
    }
    await takeSnapshot(ctx.prisma);
    await createFailureFunction();
  });

  afterEach(async () => {
    await removeFailures();
    await restoreSnapshot(ctx.prisma);
    ctx.emails.clear();
  });

  afterAll(async () => {
    await ctx.prisma.$executeRaw`DROP FUNCTION IF EXISTS simulate_failure() CASCADE`;
    await dropSnapshot(ctx.prisma);
    await ctx.close();
  });

  async function createFailureFunction(): Promise<void> {
    await ctx.prisma.$executeRaw`
      CREATE OR REPLACE FUNCTION simulate_failure() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'falha simulada'; END $$
    `;
  }

  /** O banco recusa o registro de auditoria. */
  async function failAudit(): Promise<void> {
    await ctx.prisma.$executeRaw`
      CREATE TRIGGER simulated_failure BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION simulate_failure()
    `;
  }

  /**
   * O banco recusa a escrita só no `COMMIT`, depois de a auditoria já ter sido inserida: registro gravado
   * fora da transação sobreviveria.
   */
  async function failWritesOnCommit(): Promise<void> {
    await ctx.prisma.$executeRaw`
      DO $$
      DECLARE table_name text;
      BEGIN
        FOR table_name IN
          SELECT tablename FROM pg_tables
          WHERE schemaname = 'public' AND tablename NOT IN ('_prisma_migrations', 'audit_logs')
        LOOP
          EXECUTE format(
            'CREATE CONSTRAINT TRIGGER simulated_failure AFTER INSERT OR UPDATE OR DELETE ON public.%I '
            'DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION simulate_failure()', table_name);
        END LOOP;
      END $$
    `;
  }

  async function removeFailures(): Promise<void> {
    await ctx.prisma.$executeRaw`
      DO $$
      DECLARE table_name text;
      BEGIN
        FOR table_name IN SELECT tablename FROM pg_tables WHERE schemaname = 'public'
        LOOP
          EXECUTE format('DROP TRIGGER IF EXISTS simulated_failure ON public.%I', table_name);
        END LOOP;
      END $$
    `;
  }

  function send({ route, params = {}, query = {}, body, role }: Call): request.Test {
    const [method = '', template = ''] = route.split(' ');
    const path = template.replace(/:(\w+)/g, (_match, name: string) => params[name] ?? `faltou-${name}`);
    const pending = request(ctx.app.getHttpServer())[method.toLowerCase() as HttpMethod](path).query(query);

    if (role) {
      void pending.set('Authorization', `Bearer ${tokens.get(role)}`);
    }

    return body ? pending.send(body) : pending;
  }

  /** Convites que o circuito faz: sem rota por enquanto, então a chamada é direta no service. */
  async function expectAtomicServiceCall(userId: string, action: string, call: () => Promise<unknown>): Promise<void> {
    const before = await databaseFingerprint(ctx.prisma);
    const sent = ctx.emails.messages.length;

    await failAudit();
    await expect(call()).rejects.toThrow();
    await removeFailures();
    await failWritesOnCommit();
    await expect(call()).rejects.toThrow();
    await removeFailures();
    expect(await databaseFingerprint(ctx.prisma)).toBe(before);
    expect(ctx.emails.messages).toHaveLength(sent);

    await call();
    const logs = await ctx.prisma.auditLog.findMany({
      where: { entity: 'Invitation' },
      orderBy: { createdAt: 'desc' },
    });
    const invitations = await ctx.prisma.invitation.findMany({ select: { tokenHash: true } });
    expect(logs[0]).toMatchObject({ action, userId });
    expectNoneIn(logs, [...PERSONAL_VALUES, ...invitations.map(({ tokenHash }) => tokenHash)]);
  }

  function expectNoneIn(logs: unknown, values: string[]): void {
    const content = JSON.stringify(logs);
    values.forEach((value) => expect(content).not.toContain(value));
  }

  async function expectNothingChanged(call: Call): Promise<void> {
    const before = await databaseFingerprint(ctx.prisma);
    const { status } = await send(call);

    expect(status).toBe(500);
    expect(await databaseFingerprint(ctx.prisma)).toBe(before);
  }

  /** Atendida, a chamada deixa registro, e ele não traz valor pessoal. */
  async function expectAuditWithoutPersonalData(call: Call): Promise<void> {
    const before = await ctx.prisma.auditLog.count();
    const response = await send(call);
    const logs = await ctx.prisma.auditLog.findMany();
    const content = JSON.stringify(logs);
    const secrets = await ctx.prisma.passenger.findMany({ select: { rgHash: true, rgEncrypted: true } });

    expect({ status: response.status, text: response.ok ? null : response.text }).toMatchObject({ text: null });
    expect(logs.length).toBeGreaterThan(before);
    [...PERSONAL_VALUES, ...secrets.flatMap(({ rgHash, rgEncrypted }) => [rgHash, rgEncrypted])].forEach((value) =>
      expect(content).not.toContain(value),
    );
  }

  async function expectAtomicAudit(call: Call): Promise<void> {
    await failAudit();
    await expectNothingChanged(call);
    await removeFailures();

    await failWritesOnCommit();
    await expectNothingChanged(call);
    await removeFailures();

    await expectAuditWithoutPersonalData(call);
  }

  async function expectExportRefusedWithoutAudit(call: Call): Promise<void> {
    await failAudit();
    const refused = await send(call);
    await removeFailures();

    expect(refused.status).toBe(500);
    expect(refused.body).toEqual({
      statusCode: 500,
      message: 'Não foi possível gerar o arquivo. Tente novamente em instantes.',
      error: 'Internal Server Error',
    });
    expect(refused.headers['content-type']).toContain('application/json');
    expect(refused.headers).not.toHaveProperty('content-disposition');
  }

  function fromLastEmail(pattern: RegExp): string {
    const [, found] = pattern.exec(ctx.emails.messages.at(-1)?.text ?? '') ?? [];

    if (!found) {
      throw new Error(`${pattern} não encontrado no último e-mail`);
    }

    return found;
  }

  const emailedToken = (): string => fromLastEmail(/token=([a-f0-9]+)/);

  describe.each(AUDITED_ROUTES)('$route', (call) => {
    it('desfaz a escrita quando a auditoria falha', async () => {
      await failAudit();
      await expectNothingChanged(call);
    });

    it('não deixa registro quando a escrita falha', async () => {
      await failWritesOnCommit();
      await expectNothingChanged(call);
    });

    it('registra sem valor pessoal', async () => {
      await expectAuditWithoutPersonalData(call);
    });
  });

  // ── Exportações ────────────────────────────────────────────────
  describe.each(EXPORT_ROUTES)('$route', (call) => {
    it('não entrega o arquivo quando a auditoria falha', async () => {
      await expectExportRefusedWithoutAudit(call);
    });

    it('entrega o arquivo e registra a exportação', async () => {
      const before = await ctx.prisma.auditLog.count({ where: { action: 'EXPORT' } });
      const response = await send(call).expect(200);

      expect(response.headers['content-disposition']).toContain('attachment');
      expect(await ctx.prisma.auditLog.count({ where: { action: 'EXPORT' } })).toBe(before + 1);
      expectNoneIn(await ctx.prisma.auditLog.findMany(), PERSONAL_VALUES);
    });
  });

  it('cobre toda rota que devolve arquivo', () => {
    expect(EXPORT_ROUTES.map(({ route }) => route).sort()).toEqual([
      'GET /circuits/:circuitId/events/:eventId/financial-report.pdf',
      'GET /circuits/:circuitId/events/:eventId/financial-summary/export',
      'GET /circuits/:circuitId/events/:eventId/passengers/export.pdf',
      'GET /circuits/:circuitId/events/:eventId/passengers/export.xlsx',
      'GET /circuits/:circuitId/events/:eventId/payments/export',
      'GET /circuits/:circuitId/events/:eventId/payments/receipt.pdf',
      'GET /events/:eventId/refunds/export',
    ]);
  });

  // ── Fluxos que a matriz não alcança com sucesso ────────────────
  it('convite de assistente: cada passo é atômico com a auditoria', async () => {
    const role = 'CONGREGATION_COORDINATOR';
    const team = '/congregations/:congregationId/team/assistant';
    const params = { congregationId: OWN.ownCongregation };
    const invite = { name: 'Fulano Assistente', email: 'fulano.assistente@suoac.test', phone: PERSONAL_PHONE };
    await ctx.prisma.invitation.deleteMany({ where: { congregationId: OWN.ownCongregation } });
    await send({ route: `DELETE ${team}`, params, role }).expect(204);

    await expectAtomicAudit({ route: `POST ${team}`, params, body: invite, role });
    await expectAtomicAudit({ route: `POST ${team}/invitation/resend`, params, role });
    await expectAtomicAudit({
      route: 'POST /invitations/:token/acceptances',
      params: { token: emailedToken() },
      body: { name: 'Fulano Assistente', phone: PERSONAL_PHONE, password: PASSWORD },
    });
  });

  it('convite de coordenador: criar, reenviar, recusar e revogar são atômicos com a auditoria', async () => {
    const invitations = ctx.app.get(InvitationsService);
    const email = accountEmail('CIRCUIT_COORDINATOR');
    const { id: sub } = await ctx.prisma.user.findUniqueOrThrow({ where: { email } });
    const user = {
      sub,
      email,
      role: 'CIRCUIT_COORDINATOR' as const,
      circuitId: OWN.circuit,
      congregationId: null,
    };
    const input = {
      name: 'Fulano Convidado',
      email: 'fulano.convidado@suoac.test',
      phone: PERSONAL_PHONE,
      role: 'CONGREGATION_COORDINATOR' as const,
      congregationId: OWN.ownCongregation,
    };
    await expectAtomicServiceCall(sub, 'CREATE', () => invitations.create(input, user));
    const { id } = await ctx.prisma.invitation.findFirstOrThrow({ where: { email: input.email } });
    await ctx.emails.waitForCount(1);
    await expectAtomicServiceCall(sub, 'UPDATE', () => invitations.resend(id, user));
    await ctx.emails.waitForCount(2);

    await expectAtomicAudit({
      route: 'POST /invitations/:token/declines',
      params: { token: emailedToken() },
      body: { reason: 'NOT_THE_PERSON' },
    });
    const declines = await ctx.prisma.auditLog.findMany({ where: { entity: 'Invitation', userId: null } });
    expect(declines).toHaveLength(1);
    expect(declines[0]).toMatchObject({ entityId: id, details: { actor: { type: 'INVITEE' } } });
    expectNoneIn(declines, ['NOT_THE_PERSON']);
    await ctx.emails.waitForCount(3);

    await invitations.resend(id, user);
    await ctx.emails.waitForCount(4);
    await expectAtomicServiceCall(sub, 'UPDATE', () => invitations.revoke(id, user));
  });

  it('redefinição de senha: a troca é atômica com a auditoria', async () => {
    const email = accountEmail('CONGREGATION_COORDINATOR');
    await send({ route: 'POST /auth/password-reset-requests', body: { email } }).expect(204);
    await ctx.emails.waitForCount(1);

    await expectAtomicAudit({
      route: 'POST /auth/password-resets',
      body: { token: emailedToken(), newPassword: 'SenhaNova@456' },
    });
  });

  it('autocadastro do circuito: a confirmação é atômica com a auditoria', async () => {
    const signup = {
      coordinator: {
        name: 'Fulano Coordenador',
        email: 'fulano.signup@suoac.test',
        phone: PERSONAL_PHONE,
        password: PASSWORD,
      },
      circuit: { name: 'SP-99', city: 'Campinas', state: 'SP' },
      congregations: [{ code: 'sp99-central', name: 'Central' }],
    };
    await send({ route: 'POST /auth/circuit-signups', body: signup }).expect(202);
    await ctx.emails.waitForCount(1);

    await expectAtomicAudit({
      route: 'POST /auth/circuit-signups/confirmations',
      body: { email: signup.coordinator.email, code: fromLastEmail(/\b(\d{6})\b/) },
    });
  });

  it.each([
    ['com pagamento', { payment: { amount: 40, paidAt: new Date().toISOString(), observations: 'Fulano pagou' } }],
    ['isenta', { exemptionReason: 'Fulano é voluntário' }],
  ])(
    'inscrição de pessoa nova %s: cadastro, inscrição e pagamento são atômicos com a auditoria',
    async (_case, extra) => {
      await expectAtomicAudit({
        route: 'POST /events/:eventId/passengers',
        params: { eventId: OWN.openEvent },
        role: 'CIRCUIT_COORDINATOR',
        body: {
          congregationId: OWN.ownCongregation,
          name: 'Fulano Novo',
          rg: PERSONAL_RG,
          phone: PERSONAL_PHONE,
          observations: 'Fulano vai na frente',
          dayIds: [OWN.openDay],
          ...extra,
        },
      });
    },
  );

  it('acusa rota de escrita nova que não audita', () => {
    const routes = WRITE_ROUTES.map(({ route }) => route);

    expect(ROUTES_WITHOUT_AUDIT.filter((route) => !routes.includes(route))).toEqual([]);
    expect(AUDITED_ROUTES.length).toBe(routes.length - ROUTES_WITHOUT_AUDIT.length);
  });
});
