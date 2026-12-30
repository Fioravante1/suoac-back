import { UserRole } from '../../src/generated/prisma/enums';
import { FOREIGN, futureDate, NEW_PASSWORD, OWN } from './scenario';

/**
 * Matriz de acesso: quem entra em cada rota da API e o que acontece com recurso de outro circuito e de
 * outra congregação. Os papéis são escritos aqui à mão, e não lidos dos decorators, porque a matriz
 * existe para acusar decorator errado.
 *
 * Rota nova sem linha aqui faz a suíte falhar. Não tire rota nem crie exceção para ela passar.
 */

type Params = Record<string, string>;

/** Troca ids do caminho por ids de recurso alheio; `status` é a recusa que a rota dá hoje. */
export interface Swap {
  params: Params;
  /** `422` só na importação, que trata evento sem a congregação como regra de negócio. */
  status: 403 | 404 | 422;
  /** Quando os papéis de congregação recebem outra recusa. */
  congregationStatus?: 403 | 404;
}

export interface RouteCase {
  route: string;
  access: 'PUBLIC' | readonly UserRole[];
  /** Ids do próprio circuito e da própria congregação: com eles, quem tem acesso é atendido. */
  params?: Params;
  query?: Params;
  body?: object;
  /** Só quando a resposta de quem tem acesso não é 2xx; o motivo fica ao lado. */
  status?: number;
  /** Cobre cada id do caminho, um de cada vez. */
  otherCircuit?: readonly Swap[];
  /** Recurso de outra congregação do mesmo circuito; `CIRCUIT_WIDE` quando o id é do circuito inteiro. */
  otherCongregation?: readonly Swap[] | 'CIRCUIT_WIDE';
}

/** Id recebido no corpo ou na consulta, com dono errado. */
export interface IdFieldCase {
  route: string;
  field: string;
  owner: 'OTHER_CIRCUIT' | 'OTHER_CONGREGATION';
  params: Params;
  query?: Params;
  body?: object;
  /** `200` só onde o filtro alheio não traz dado nenhum dele; a suíte confere o corpo. */
  status: 200 | 400 | 403 | 404 | 422;
}

export const CIRCUIT_ROLES = [UserRole.CIRCUIT_COORDINATOR, UserRole.CIRCUIT_ASSISTANT] as const;
export const CONGREGATION_ROLES = [UserRole.CONGREGATION_COORDINATOR, UserRole.CONGREGATION_ASSISTANT] as const;
export const EVERY_ROLE = [...CIRCUIT_ROLES, ...CONGREGATION_ROLES] as const;

const UNKNOWN_TOKEN = { token: 'convite-inexistente' };
const YESTERDAY = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
const IMPORT_ROWS = [{ line: 1, name: 'Passageiro Importado', rg: '5555555' }];

const NEW_EVENT = {
  title: 'Evento novo',
  type: 'ASSEMBLY',
  ticketPrice: 40,
  registrationDeadline: futureDate(10),
  paymentDeadline: futureDate(12),
  venue: 'Salão de Assembleias',
  days: [{ date: futureDate(30), departureTime: '06:00', returnTime: '18:00' }],
};
const NEW_USER = {
  name: 'Conta Nova',
  email: 'conta.nova@suoac.test',
  password: NEW_PASSWORD,
  role: UserRole.CONGREGATION_ASSISTANT,
};

// ── Trocas que se repetem ────────────────────────────────────────
const inOwnCircuit = (params: Params): Params => ({ circuitId: OWN.circuit, ...params });

const FOREIGN_EVENT: readonly Swap[] = [{ params: { eventId: FOREIGN.openEvent }, status: 403 }];
const FOREIGN_CIRCUIT: readonly Swap[] = [{ params: { circuitId: FOREIGN.circuit }, status: 403 }];
const FOREIGN_CONGREGATION: readonly Swap[] = [{ params: { congregationId: FOREIGN.ownCongregation }, status: 403 }];
const SIBLING_CONGREGATION: readonly Swap[] = [{ params: { congregationId: OWN.siblingCongregation }, status: 403 }];
/** Rotas `/circuits/:circuitId/events/:eventId/...`: o circuito cai no guard, o evento no service. */
const FOREIGN_CIRCUIT_OR_EVENT: readonly Swap[] = [
  ...FOREIGN_CIRCUIT,
  { params: { eventId: FOREIGN.openEvent }, status: 404 },
];

const FOREIGN_EVENT_OR_CONGREGATION: readonly Swap[] = [
  ...FOREIGN_EVENT,
  { params: { congregationId: FOREIGN.ownCongregation }, status: 404, congregationStatus: 403 },
];

const siblingEvent = (status: Swap['status']): readonly Swap[] => [{ params: { eventId: OWN.siblingEvent }, status }];
const swapId = (id: string, status: 403 | 404 = 403): readonly Swap[] => [{ params: { id }, status }];

export const ROUTE_CASES: readonly RouteCase[] = [
  // ── Saúde ──────────────────────────────────────────────────────
  { route: 'GET /health', access: 'PUBLIC', status: 200 },
  { route: 'GET /ready', access: 'PUBLIC', status: 200 },

  // ── Autenticação ───────────────────────────────────────────────
  // Nas públicas, o corpo vazio basta: o `400` vem depois dos guards e não grava nada.
  { route: 'POST /auth/login', access: 'PUBLIC', body: {}, status: 400 },
  { route: 'POST /auth/refresh', access: 'PUBLIC', body: {}, status: 400 },
  { route: 'POST /auth/password-reset-requests', access: 'PUBLIC', body: {}, status: 400 },
  { route: 'POST /auth/password-reset-verifications', access: 'PUBLIC', body: {}, status: 400 },
  { route: 'POST /auth/password-resets', access: 'PUBLIC', body: {}, status: 400 },
  { route: 'POST /auth/circuit-signups', access: 'PUBLIC', body: {}, status: 400 },
  { route: 'POST /auth/circuit-signups/confirmations', access: 'PUBLIC', body: {}, status: 400 },
  { route: 'POST /auth/logout', access: EVERY_ROLE },
  {
    route: 'POST /auth/change-password',
    access: EVERY_ROLE,
    body: { currentPassword: 'SenhaForte@123', newPassword: NEW_PASSWORD },
  },
  { route: 'GET /auth/password-change-context', access: EVERY_ROLE },

  // ── Convites: quem chama ainda não tem conta ───────────────────
  { route: 'GET /invitations/:token', access: 'PUBLIC', params: UNKNOWN_TOKEN, status: 404 },
  { route: 'POST /invitations/:token/acceptances', access: 'PUBLIC', params: UNKNOWN_TOKEN, body: {}, status: 400 },
  { route: 'POST /invitations/:token/declines', access: 'PUBLIC', params: UNKNOWN_TOKEN, body: {}, status: 400 },
  { route: 'POST /invitations/:token/renewal-requests', access: 'PUBLIC', params: UNKNOWN_TOKEN, status: 404 },

  // ── Circuito ───────────────────────────────────────────────────
  { route: 'GET /circuits/me', access: EVERY_ROLE },
  {
    route: 'GET /circuits/:circuitId/summary',
    access: CIRCUIT_ROLES,
    params: { circuitId: OWN.circuit },
    otherCircuit: FOREIGN_CIRCUIT,
  },
  {
    route: 'GET /circuits/:id',
    access: EVERY_ROLE,
    params: { id: OWN.circuit },
    otherCircuit: swapId(FOREIGN.circuit),
    otherCongregation: 'CIRCUIT_WIDE',
  },
  {
    route: 'PATCH /circuits/:id',
    access: CIRCUIT_ROLES,
    params: { id: OWN.circuit },
    body: { city: 'Jundiaí' },
    otherCircuit: swapId(FOREIGN.circuit),
  },

  // ── Usuários ───────────────────────────────────────────────────
  {
    route: 'POST /circuits/:circuitId/users',
    access: CIRCUIT_ROLES,
    params: { circuitId: OWN.circuit },
    body: { ...NEW_USER, congregationId: OWN.ownCongregation },
    otherCircuit: FOREIGN_CIRCUIT,
  },
  {
    route: 'GET /circuits/:circuitId/users',
    access: CIRCUIT_ROLES,
    params: { circuitId: OWN.circuit },
    otherCircuit: FOREIGN_CIRCUIT,
  },
  { route: 'GET /users/me', access: EVERY_ROLE },
  { route: 'PATCH /users/me', access: EVERY_ROLE, body: { name: 'Nome Novo' } },
  {
    route: 'GET /users/:id',
    access: CIRCUIT_ROLES,
    params: { id: OWN.siblingAccount },
    otherCircuit: swapId(FOREIGN.siblingAccount),
  },
  {
    route: 'PATCH /users/:id',
    access: CIRCUIT_ROLES,
    params: { id: OWN.siblingAccount },
    body: { name: 'Nome Novo' },
    otherCircuit: swapId(FOREIGN.siblingAccount),
  },
  {
    route: 'DELETE /users/:id',
    access: CIRCUIT_ROLES,
    params: { id: OWN.siblingAccount },
    otherCircuit: swapId(FOREIGN.siblingAccount),
  },

  // ── Congregações ───────────────────────────────────────────────
  {
    route: 'POST /circuits/:circuitId/congregations',
    access: CIRCUIT_ROLES,
    params: { circuitId: OWN.circuit },
    body: { code: 'NOVA', name: 'Congregação Nova', email: 'congregacao.nova@suoac.test' },
    otherCircuit: FOREIGN_CIRCUIT,
  },
  {
    route: 'GET /circuits/:circuitId/congregations',
    access: CIRCUIT_ROLES,
    params: { circuitId: OWN.circuit },
    otherCircuit: FOREIGN_CIRCUIT,
  },
  {
    route: 'GET /congregations/:id',
    access: EVERY_ROLE,
    params: { id: OWN.ownCongregation },
    otherCircuit: swapId(FOREIGN.ownCongregation),
    otherCongregation: swapId(OWN.siblingCongregation),
  },
  {
    route: 'PATCH /congregations/:id',
    access: CIRCUIT_ROLES,
    params: { id: OWN.ownCongregation },
    body: { city: 'Jundiaí' },
    otherCircuit: swapId(FOREIGN.ownCongregation),
  },
  {
    route: 'DELETE /congregations/:id',
    access: CIRCUIT_ROLES,
    params: { id: OWN.ownCongregation },
    otherCircuit: swapId(FOREIGN.ownCongregation),
  },

  // ── Equipe da congregação ──────────────────────────────────────
  {
    route: 'GET /congregations/:congregationId/team',
    access: [UserRole.CONGREGATION_COORDINATOR],
    params: { congregationId: OWN.ownCongregation },
    otherCircuit: FOREIGN_CONGREGATION,
    otherCongregation: SIBLING_CONGREGATION,
  },
  {
    route: 'GET /congregations/:congregationId/team/members',
    access: CONGREGATION_ROLES,
    params: { congregationId: OWN.ownCongregation },
    otherCircuit: FOREIGN_CONGREGATION,
    otherCongregation: SIBLING_CONGREGATION,
  },
  {
    route: 'POST /congregations/:congregationId/team/assistant',
    access: [UserRole.CONGREGATION_COORDINATOR],
    params: { congregationId: OWN.ownCongregation },
    body: { name: 'Assistente Novo', email: 'assistente.novo@suoac.test' },
    // A congregação já tem assistente, que é uma das quatro contas da matriz.
    status: 409,
    otherCircuit: FOREIGN_CONGREGATION,
    otherCongregation: SIBLING_CONGREGATION,
  },
  {
    route: 'POST /congregations/:congregationId/team/assistant/invitation/resend',
    access: [UserRole.CONGREGATION_COORDINATOR],
    params: { congregationId: OWN.ownCongregation },
    // Mesmo motivo do convite novo.
    status: 409,
    otherCircuit: FOREIGN_CONGREGATION,
    otherCongregation: SIBLING_CONGREGATION,
  },
  {
    route: 'DELETE /congregations/:congregationId/team/assistant/invitation',
    access: [UserRole.CONGREGATION_COORDINATOR],
    params: { congregationId: OWN.ownCongregation },
    otherCircuit: FOREIGN_CONGREGATION,
    otherCongregation: SIBLING_CONGREGATION,
  },
  {
    route: 'DELETE /congregations/:congregationId/team/assistant',
    access: [UserRole.CONGREGATION_COORDINATOR],
    params: { congregationId: OWN.ownCongregation },
    otherCircuit: FOREIGN_CONGREGATION,
    otherCongregation: SIBLING_CONGREGATION,
  },

  // ── Eventos ────────────────────────────────────────────────────
  {
    route: 'POST /circuits/:circuitId/events',
    access: CIRCUIT_ROLES,
    params: { circuitId: OWN.circuit },
    body: NEW_EVENT,
    otherCircuit: FOREIGN_CIRCUIT,
  },
  {
    route: 'GET /circuits/:circuitId/events',
    access: EVERY_ROLE,
    params: { circuitId: OWN.circuit },
    otherCircuit: FOREIGN_CIRCUIT,
    otherCongregation: 'CIRCUIT_WIDE',
  },
  {
    route: 'GET /circuits/:circuitId/events/current',
    access: EVERY_ROLE,
    params: { circuitId: OWN.circuit },
    otherCircuit: FOREIGN_CIRCUIT,
    otherCongregation: 'CIRCUIT_WIDE',
  },
  {
    route: 'GET /events/:id',
    access: EVERY_ROLE,
    params: { id: OWN.openEvent },
    otherCircuit: swapId(FOREIGN.openEvent),
    otherCongregation: swapId(OWN.siblingEvent, 404),
  },
  {
    route: 'POST /events/:id/duplicates',
    access: CIRCUIT_ROLES,
    params: { id: OWN.openEvent },
    otherCircuit: swapId(FOREIGN.openEvent, 404),
  },
  {
    route: 'PATCH /events/:id',
    access: CIRCUIT_ROLES,
    params: { id: OWN.openEvent },
    body: { title: 'Título novo' },
    otherCircuit: swapId(FOREIGN.openEvent),
  },
  {
    route: 'PATCH /events/:id/status',
    access: CIRCUIT_ROLES,
    params: { id: OWN.openEvent },
    body: { status: 'CLOSED' },
    otherCircuit: swapId(FOREIGN.openEvent),
  },
  {
    route: 'PATCH /events/:id/cancel',
    access: [UserRole.CIRCUIT_COORDINATOR],
    params: { id: OWN.openEvent },
    otherCircuit: swapId(FOREIGN.openEvent),
  },
  {
    route: 'DELETE /events/:id',
    access: CIRCUIT_ROLES,
    params: { id: OWN.draftEvent },
    otherCircuit: swapId(FOREIGN.draftEvent),
  },

  // ── Dias do evento ─────────────────────────────────────────────
  {
    route: 'GET /events/:eventId/days',
    access: EVERY_ROLE,
    params: { eventId: OWN.openEvent },
    otherCircuit: FOREIGN_EVENT,
    otherCongregation: siblingEvent(404),
  },
  {
    route: 'POST /events/:eventId/days',
    access: CIRCUIT_ROLES,
    params: { eventId: OWN.openEvent },
    body: { date: futureDate(33), departureTime: '06:00', returnTime: '18:00' },
    otherCircuit: FOREIGN_EVENT,
  },
  {
    route: 'GET /event-days/:id',
    access: EVERY_ROLE,
    params: { id: OWN.openDay },
    otherCircuit: swapId(FOREIGN.openDay),
    otherCongregation: swapId(OWN.siblingDay, 404),
  },
  {
    route: 'PATCH /event-days/:id',
    access: CIRCUIT_ROLES,
    params: { id: OWN.openDay },
    body: { departureTime: '07:00' },
    otherCircuit: swapId(FOREIGN.openDay),
  },
  {
    route: 'PATCH /event-days/:id/cancel',
    access: [UserRole.CIRCUIT_COORDINATOR],
    params: { id: OWN.openDay },
    otherCircuit: swapId(FOREIGN.openDay),
  },
  {
    route: 'DELETE /event-days/:id',
    access: CIRCUIT_ROLES,
    params: { id: OWN.draftDay },
    otherCircuit: swapId(FOREIGN.draftDay),
  },

  // ── Ônibus e ocupação ──────────────────────────────────────────
  {
    route: 'POST /events/:eventId/buses',
    access: CIRCUIT_ROLES,
    params: { eventId: OWN.openEvent },
    body: { eventDayIds: [OWN.openDay], quantity: 1 },
    otherCircuit: FOREIGN_EVENT,
  },
  {
    route: 'GET /events/:eventId/occupancy',
    access: CIRCUIT_ROLES,
    params: { eventId: OWN.openEvent },
    otherCircuit: FOREIGN_EVENT,
  },
  {
    route: 'GET /events/:eventId/days/:eventDayId/passengers-without-seat',
    access: CIRCUIT_ROLES,
    params: { eventId: OWN.openEvent, eventDayId: OWN.openDay },
    otherCircuit: [...FOREIGN_EVENT, { params: { eventDayId: FOREIGN.openDay }, status: 404 }],
  },
  {
    route: 'GET /buses/:busId/passengers',
    access: CIRCUIT_ROLES,
    params: { busId: OWN.bus },
    otherCircuit: [{ params: { busId: FOREIGN.bus }, status: 403 }],
  },
  {
    route: 'PATCH /event-passengers/:id/days/:eventDayId/seat',
    access: CIRCUIT_ROLES,
    params: { id: OWN.ownEnrollment, eventDayId: OWN.openDay },
    body: { busId: OWN.bus, seatNumber: 10 },
    otherCircuit: [...swapId(FOREIGN.ownEnrollment), { params: { eventDayId: FOREIGN.openDay }, status: 404 }],
  },

  // ── Situação da lista da congregação ───────────────────────────
  {
    route: 'GET /events/:eventId/congregation-statuses',
    access: CIRCUIT_ROLES,
    params: { eventId: OWN.openEvent },
    otherCircuit: FOREIGN_EVENT,
  },
  {
    route: 'GET /events/:eventId/congregation-statuses/:congregationId',
    access: EVERY_ROLE,
    params: { eventId: OWN.openEvent, congregationId: OWN.ownCongregation },
    otherCircuit: FOREIGN_EVENT_OR_CONGREGATION,
    otherCongregation: [...SIBLING_CONGREGATION, ...siblingEvent(403)],
  },
  {
    route: 'PATCH /events/:eventId/congregation-statuses/:congregationId',
    access: [...CIRCUIT_ROLES, UserRole.CONGREGATION_COORDINATOR],
    params: { eventId: OWN.openEvent, congregationId: OWN.ownCongregation },
    body: { status: 'FINALIZED' },
    otherCircuit: FOREIGN_EVENT_OR_CONGREGATION,
    otherCongregation: [...SIBLING_CONGREGATION, ...siblingEvent(403)],
  },

  // ── Passageiros ────────────────────────────────────────────────
  {
    route: 'POST /congregations/:congregationId/passengers',
    access: EVERY_ROLE,
    params: { congregationId: OWN.ownCongregation },
    body: { name: 'Passageiro Novo', rg: '6666666' },
    otherCircuit: FOREIGN_CONGREGATION,
    otherCongregation: SIBLING_CONGREGATION,
  },
  {
    route: 'GET /congregations/:congregationId/passengers',
    access: EVERY_ROLE,
    params: { congregationId: OWN.ownCongregation },
    otherCircuit: FOREIGN_CONGREGATION,
    otherCongregation: SIBLING_CONGREGATION,
  },
  {
    route: 'GET /congregations/:congregationId/passengers/search',
    access: EVERY_ROLE,
    params: { congregationId: OWN.ownCongregation },
    query: { q: 'Inscrito' },
    otherCircuit: FOREIGN_CONGREGATION,
    otherCongregation: SIBLING_CONGREGATION,
  },
  {
    route: 'GET /circuits/:circuitId/passengers',
    access: EVERY_ROLE,
    params: { circuitId: OWN.circuit },
    otherCircuit: FOREIGN_CIRCUIT,
    otherCongregation: 'CIRCUIT_WIDE',
  },
  {
    route: 'GET /passengers/:id',
    access: EVERY_ROLE,
    params: { id: OWN.ownFreePassenger },
    otherCircuit: swapId(FOREIGN.ownFreePassenger),
    otherCongregation: swapId(OWN.siblingFreePassenger),
  },
  {
    route: 'PATCH /passengers/:id',
    access: EVERY_ROLE,
    params: { id: OWN.ownFreePassenger },
    body: { name: 'Nome Novo' },
    otherCircuit: swapId(FOREIGN.ownFreePassenger),
    otherCongregation: swapId(OWN.siblingFreePassenger),
  },
  {
    route: 'DELETE /passengers/:id',
    access: EVERY_ROLE,
    params: { id: OWN.ownFreePassenger },
    otherCircuit: swapId(FOREIGN.ownFreePassenger),
    otherCongregation: swapId(OWN.siblingFreePassenger),
  },

  // ── Inscrições ─────────────────────────────────────────────────
  {
    route: 'POST /events/:eventId/passengers',
    access: EVERY_ROLE,
    params: { eventId: OWN.openEvent },
    body: { passengerId: OWN.ownFreePassenger, dayIds: [OWN.openDay] },
    otherCircuit: FOREIGN_EVENT,
    otherCongregation: siblingEvent(403),
  },
  {
    route: 'GET /events/:eventId/passengers',
    access: EVERY_ROLE,
    params: { eventId: OWN.openEvent },
    otherCircuit: FOREIGN_EVENT,
    otherCongregation: siblingEvent(403),
  },
  {
    route: 'GET /events/:eventId/passenger-suggestions',
    access: EVERY_ROLE,
    params: { eventId: OWN.openEvent },
    query: { q: 'Livre' },
    otherCircuit: FOREIGN_EVENT,
    otherCongregation: siblingEvent(404),
  },
  ...['export.pdf', 'export.xlsx'].map(
    (file): RouteCase => ({
      route: `GET /circuits/:circuitId/events/:eventId/passengers/${file}`,
      access: EVERY_ROLE,
      params: inOwnCircuit({ eventId: OWN.openEvent }),
      otherCircuit: FOREIGN_CIRCUIT_OR_EVENT,
      otherCongregation: siblingEvent(403),
    }),
  ),
  {
    route: 'GET /event-passengers/:id',
    access: EVERY_ROLE,
    params: { id: OWN.ownEnrollment },
    otherCircuit: swapId(FOREIGN.ownEnrollment),
    otherCongregation: swapId(OWN.siblingEnrollment),
  },
  {
    route: 'PATCH /event-passengers/:id/days',
    access: EVERY_ROLE,
    params: { id: OWN.ownEnrollment },
    body: { dayIds: [OWN.openDay, OWN.openSecondDay] },
    otherCircuit: swapId(FOREIGN.ownEnrollment),
    otherCongregation: swapId(OWN.siblingEnrollment),
  },
  {
    route: 'DELETE /event-passengers/:id',
    access: EVERY_ROLE,
    params: { id: OWN.ownEnrollment },
    otherCircuit: swapId(FOREIGN.ownEnrollment),
    otherCongregation: swapId(OWN.siblingEnrollment),
  },
  {
    route: 'POST /events/:eventId/passenger-imports/preview',
    access: EVERY_ROLE,
    params: { eventId: OWN.openEvent },
    body: { congregationId: OWN.ownCongregation, rows: IMPORT_ROWS },
    otherCircuit: FOREIGN_EVENT,
    otherCongregation: siblingEvent(422),
  },
  {
    route: 'POST /events/:eventId/passenger-imports',
    access: EVERY_ROLE,
    params: { eventId: OWN.openEvent },
    body: { congregationId: OWN.ownCongregation, rows: IMPORT_ROWS, dayIds: [OWN.openDay] },
    otherCircuit: FOREIGN_EVENT,
    otherCongregation: siblingEvent(422),
  },

  // ── Pagamentos ─────────────────────────────────────────────────
  {
    route: 'POST /event-passengers/:eventPassengerId/payments',
    access: EVERY_ROLE,
    params: { eventPassengerId: OWN.ownEnrollment },
    body: { amount: 10, paidAt: YESTERDAY },
    otherCircuit: [{ params: { eventPassengerId: FOREIGN.ownEnrollment }, status: 403 }],
    otherCongregation: [{ params: { eventPassengerId: OWN.siblingEnrollment }, status: 403 }],
  },
  {
    route: 'GET /event-passengers/:eventPassengerId/payments',
    access: EVERY_ROLE,
    params: { eventPassengerId: OWN.ownEnrollment },
    otherCircuit: [{ params: { eventPassengerId: FOREIGN.ownEnrollment }, status: 403 }],
    otherCongregation: [{ params: { eventPassengerId: OWN.siblingEnrollment }, status: 403 }],
  },
  {
    route: 'GET /events/:eventId/payments',
    access: EVERY_ROLE,
    params: { eventId: OWN.openEvent },
    otherCircuit: FOREIGN_EVENT,
    otherCongregation: siblingEvent(403),
  },
  {
    route: 'GET /circuits/:circuitId/events/:eventId/payments/export',
    access: EVERY_ROLE,
    params: inOwnCircuit({ eventId: OWN.openEvent }),
    otherCircuit: FOREIGN_CIRCUIT_OR_EVENT,
    otherCongregation: siblingEvent(403),
  },
  {
    route: 'GET /circuits/:circuitId/events/:eventId/payments/receipt.pdf',
    access: EVERY_ROLE,
    params: inOwnCircuit({ eventId: OWN.openEvent }),
    query: { congregationId: OWN.ownCongregation },
    otherCircuit: FOREIGN_CIRCUIT_OR_EVENT,
    otherCongregation: siblingEvent(403),
  },
  {
    route: 'DELETE /payments/:id',
    access: EVERY_ROLE,
    params: { id: OWN.ownPayment },
    otherCircuit: swapId(FOREIGN.ownPayment),
    otherCongregation: swapId(OWN.siblingPayment),
  },

  // ── Devoluções ─────────────────────────────────────────────────
  {
    route: 'GET /events/:eventId/refunds/summary',
    access: EVERY_ROLE,
    params: { eventId: OWN.cancelledEvent },
    otherCircuit: FOREIGN_EVENT,
    otherCongregation: siblingEvent(403),
  },
  {
    route: 'GET /events/:eventId/refunds/export',
    access: EVERY_ROLE,
    params: { eventId: OWN.cancelledEvent },
    otherCircuit: FOREIGN_EVENT,
    otherCongregation: siblingEvent(403),
  },
  {
    route: 'GET /events/:eventId/refunds',
    access: EVERY_ROLE,
    params: { eventId: OWN.cancelledEvent },
    otherCircuit: FOREIGN_EVENT,
    otherCongregation: siblingEvent(403),
  },
  {
    route: 'POST /events/:eventId/refunds',
    access: EVERY_ROLE,
    params: { eventId: OWN.cancelledEvent },
    body: { congregationId: OWN.ownCongregation, amount: 10, refundedAt: YESTERDAY },
    otherCircuit: FOREIGN_EVENT,
    otherCongregation: siblingEvent(403),
  },
  {
    route: 'DELETE /refunds/:id',
    access: EVERY_ROLE,
    params: { id: OWN.ownRefund },
    otherCircuit: swapId(FOREIGN.ownRefund),
    otherCongregation: swapId(OWN.siblingRefund),
  },

  // ── Despesas ───────────────────────────────────────────────────
  {
    route: 'POST /events/:eventId/expenses',
    access: CIRCUIT_ROLES,
    params: { eventId: OWN.openEvent },
    body: { description: 'Ônibus', amount: 10, category: 'BUS_PAYMENT', incurredAt: YESTERDAY },
    otherCircuit: FOREIGN_EVENT,
  },
  {
    route: 'GET /events/:eventId/expenses',
    access: CIRCUIT_ROLES,
    params: { eventId: OWN.openEvent },
    otherCircuit: FOREIGN_EVENT,
  },
  {
    route: 'GET /expenses/:id',
    access: CIRCUIT_ROLES,
    params: { id: OWN.expense },
    otherCircuit: swapId(FOREIGN.expense),
  },
  {
    route: 'PATCH /expenses/:id',
    access: CIRCUIT_ROLES,
    params: { id: OWN.expense },
    body: { amount: 20 },
    otherCircuit: swapId(FOREIGN.expense),
  },
  {
    route: 'DELETE /expenses/:id',
    access: CIRCUIT_ROLES,
    params: { id: OWN.expense },
    otherCircuit: swapId(FOREIGN.expense),
  },

  // ── Painel e relatórios ────────────────────────────────────────
  {
    route: 'GET /events/:eventId/dashboard',
    access: EVERY_ROLE,
    params: { eventId: OWN.openEvent },
    otherCircuit: FOREIGN_EVENT,
    otherCongregation: siblingEvent(403),
  },
  {
    route: 'GET /events/:eventId/overview',
    access: CIRCUIT_ROLES,
    params: { eventId: OWN.openEvent },
    otherCircuit: FOREIGN_EVENT,
  },
  {
    route: 'GET /events/:eventId/financial-summary',
    access: EVERY_ROLE,
    params: { eventId: OWN.openEvent },
    otherCircuit: FOREIGN_EVENT,
    otherCongregation: siblingEvent(403),
  },
  {
    route: 'GET /circuits/:circuitId/events/:eventId/financial-summary/export',
    access: EVERY_ROLE,
    params: inOwnCircuit({ eventId: OWN.openEvent }),
    otherCircuit: FOREIGN_CIRCUIT_OR_EVENT,
    otherCongregation: siblingEvent(403),
  },
  {
    route: 'GET /circuits/:circuitId/events/:eventId/financial-report',
    access: CIRCUIT_ROLES,
    params: inOwnCircuit({ eventId: OWN.openEvent }),
    otherCircuit: FOREIGN_CIRCUIT_OR_EVENT,
  },
  {
    route: 'GET /circuits/:circuitId/events/:eventId/financial-report.pdf',
    access: CIRCUIT_ROLES,
    params: inOwnCircuit({ eventId: OWN.openEvent }),
    query: { form: 's26' },
    otherCircuit: FOREIGN_CIRCUIT_OR_EVENT,
  },
];

// ── Ids no corpo e na consulta ───────────────────────────────────

type Owner = IdFieldCase['owner'];
type FieldInput = Pick<IdFieldCase, 'route' | 'params'> & { query?: Params; body?: object };

const OWNERS: readonly Owner[] = ['OTHER_CIRCUIT', 'OTHER_CONGREGATION'];
const OPEN_EVENT = { eventId: OWN.openEvent };
const CANCELLED_EVENT = { eventId: OWN.cancelledEvent };

function congregationOf(owner: Owner): string {
  return owner === 'OTHER_CIRCUIT' ? FOREIGN.ownCongregation : OWN.siblingCongregation;
}

/** `congregationId` alheio na consulta, pelos dois donos. */
function congregationFilter(input: FieldInput, statuses: Record<Owner, IdFieldCase['status']>): IdFieldCase[] {
  return OWNERS.map((owner) => ({
    ...input,
    owner,
    field: 'congregationId',
    query: { ...input.query, congregationId: congregationOf(owner) },
    status: statuses[owner],
  }));
}

/** `congregationId` alheio no corpo, pelos dois donos. */
function congregationInBody(input: FieldInput, statuses: Record<Owner, IdFieldCase['status']>): IdFieldCase[] {
  return OWNERS.map((owner) => ({
    ...input,
    owner,
    field: 'congregationId',
    body: { ...input.body, congregationId: congregationOf(owner) },
    status: statuses[owner],
  }));
}

const NOT_FOUND_OR_FORBIDDEN = { OTHER_CIRCUIT: 404, OTHER_CONGREGATION: 403 } as const;
const FORBIDDEN = { OTHER_CIRCUIT: 403, OTHER_CONGREGATION: 403 } as const;

/**
 * Cada caso roda com quem alcança a rota e não é dono do id: os papéis do circuito para recurso de outro
 * circuito, e os de congregação para recurso de outra congregação.
 */
export const ID_FIELD_CASES: readonly IdFieldCase[] = [
  // Consultas que recusam o filtro alheio
  ...[
    { route: 'GET /events/:eventId/passengers', params: OPEN_EVENT },
    { route: 'GET /events/:eventId/passenger-suggestions', params: OPEN_EVENT, query: { q: 'Livre' } },
    {
      route: 'GET /circuits/:circuitId/events/:eventId/passengers/export.pdf',
      params: inOwnCircuit(OPEN_EVENT),
    },
    {
      route: 'GET /circuits/:circuitId/events/:eventId/passengers/export.xlsx',
      params: inOwnCircuit(OPEN_EVENT),
    },
    { route: 'GET /events/:eventId/payments', params: OPEN_EVENT },
    { route: 'GET /circuits/:circuitId/events/:eventId/payments/export', params: inOwnCircuit(OPEN_EVENT) },
    { route: 'GET /circuits/:circuitId/events/:eventId/payments/receipt.pdf', params: inOwnCircuit(OPEN_EVENT) },
    { route: 'GET /events/:eventId/refunds', params: CANCELLED_EVENT },
  ].flatMap((input) => congregationFilter(input, NOT_FOUND_OR_FORBIDDEN)),

  // Consultas que respondem 200 sem dado alheio: lista vazia, ou os dados da própria congregação
  ...congregationFilter(
    { route: 'GET /circuits/:circuitId/passengers', params: { circuitId: OWN.circuit } },
    { OTHER_CIRCUIT: 200, OTHER_CONGREGATION: 200 },
  ),
  ...congregationFilter(
    { route: 'GET /events/:eventId/dashboard', params: OPEN_EVENT },
    { OTHER_CIRCUIT: 404, OTHER_CONGREGATION: 200 },
  ),

  // Congregação no corpo
  ...congregationInBody(
    {
      route: 'POST /events/:eventId/passengers',
      params: OPEN_EVENT,
      body: { name: 'Passageiro Novo', rg: '7777777', dayIds: [OWN.openDay] },
    },
    FORBIDDEN,
  ),
  ...congregationInBody(
    { route: 'POST /events/:eventId/passenger-imports/preview', params: OPEN_EVENT, body: { rows: IMPORT_ROWS } },
    FORBIDDEN,
  ),
  ...congregationInBody(
    {
      route: 'POST /events/:eventId/passenger-imports',
      params: OPEN_EVENT,
      body: { rows: IMPORT_ROWS, dayIds: [OWN.openDay] },
    },
    FORBIDDEN,
  ),
  ...congregationInBody(
    { route: 'POST /events/:eventId/refunds', params: CANCELLED_EVENT, body: { amount: 10, refundedAt: YESTERDAY } },
    NOT_FOUND_OR_FORBIDDEN,
  ),
  {
    route: 'POST /circuits/:circuitId/users',
    field: 'congregationId',
    owner: 'OTHER_CIRCUIT',
    params: { circuitId: OWN.circuit },
    body: { ...NEW_USER, congregationId: FOREIGN.ownCongregation },
    status: 422,
  },
  {
    route: 'PATCH /users/:id',
    field: 'congregationId',
    owner: 'OTHER_CIRCUIT',
    params: { id: OWN.siblingAccount },
    body: { congregationId: FOREIGN.ownCongregation },
    status: 422,
  },
  {
    route: 'POST /circuits/:circuitId/events',
    field: 'congregationIds',
    owner: 'OTHER_CIRCUIT',
    params: { circuitId: OWN.circuit },
    body: { ...NEW_EVENT, allCongregations: false, congregationIds: [FOREIGN.ownCongregation] },
    status: 422,
  },
  {
    route: 'PATCH /events/:id',
    field: 'congregationIds',
    owner: 'OTHER_CIRCUIT',
    params: { id: OWN.draftEvent },
    body: { allCongregations: false, congregationIds: [FOREIGN.ownCongregation] },
    status: 422,
  },

  // Passageiro, dia e ônibus
  {
    route: 'POST /events/:eventId/passengers',
    field: 'passengerId',
    owner: 'OTHER_CIRCUIT',
    params: OPEN_EVENT,
    body: { passengerId: FOREIGN.ownFreePassenger, dayIds: [OWN.openDay] },
    status: 403,
  },
  {
    route: 'POST /events/:eventId/passengers',
    field: 'passengerId',
    owner: 'OTHER_CONGREGATION',
    params: OPEN_EVENT,
    body: { passengerId: OWN.siblingFreePassenger, dayIds: [OWN.openDay] },
    status: 403,
  },
  {
    route: 'POST /events/:eventId/passengers',
    field: 'dayIds',
    owner: 'OTHER_CIRCUIT',
    params: OPEN_EVENT,
    body: { passengerId: OWN.ownFreePassenger, dayIds: [FOREIGN.openDay] },
    status: 422,
  },
  {
    route: 'GET /events/:eventId/passengers',
    field: 'eventDayIds',
    owner: 'OTHER_CIRCUIT',
    params: OPEN_EVENT,
    query: { eventDayIds: FOREIGN.openDay },
    status: 422,
  },
  {
    route: 'PATCH /event-passengers/:id/days',
    field: 'dayIds',
    owner: 'OTHER_CIRCUIT',
    params: { id: OWN.ownEnrollment },
    body: { dayIds: [FOREIGN.openDay] },
    status: 422,
  },
  {
    route: 'POST /events/:eventId/passenger-imports',
    field: 'dayIds',
    owner: 'OTHER_CIRCUIT',
    params: OPEN_EVENT,
    body: { congregationId: OWN.ownCongregation, rows: IMPORT_ROWS, dayIds: [FOREIGN.openDay] },
    status: 422,
  },
  {
    route: 'POST /events/:eventId/buses',
    field: 'eventDayIds',
    owner: 'OTHER_CIRCUIT',
    params: OPEN_EVENT,
    body: { eventDayIds: [FOREIGN.openDay], quantity: 1 },
    status: 400,
  },
  {
    route: 'PATCH /event-passengers/:id/days/:eventDayId/seat',
    field: 'busId',
    owner: 'OTHER_CIRCUIT',
    params: { id: OWN.ownEnrollment, eventDayId: OWN.openDay },
    body: { busId: FOREIGN.bus, seatNumber: 10 },
    status: 400,
  },
];
