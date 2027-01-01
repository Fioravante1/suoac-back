import type {
  Bus,
  Circuit,
  Congregation,
  CongregationEventStatus,
  Event,
  EventCongregation,
  EventDay,
  EventPassenger,
  EventPassengerDay,
  Expense,
  Invitation,
  Passenger,
  Payment,
  Refund,
  User,
  UserCongregation,
} from '../generated/prisma/client';

/**
 * O que a auditoria guarda de cada campo:
 *
 * - `value`: o valor. Só para o que não é dado pessoal.
 * - `name-only`: nunca o valor; o nome entra em `changedFields` quando o campo muda. É a classe de nome de
 *   pessoa, celular, e-mail, RG, segredo e texto livre (observações, motivo, descrição).
 * - `ignored`: nada. Campo técnico que muda sozinho.
 * - `{ nested }`: registro relacionado, filtrado pelas regras da forma indicada.
 */
export type AuditFieldRule = 'value' | 'name-only' | 'ignored' | { readonly nested: NestedShape };

/** Formas usadas em regra `nested`. Escrita à mão: derivá-la das próprias regras seria circular. */
type NestedShape = 'Bus' | 'DayPosition' | 'EventCongregation' | 'EventDay' | 'EventPassengerDay' | 'RenumberedDay';

type FieldRules<TModel, TExtra extends string = never> = Record<keyof TModel | TExtra, AuditFieldRule>;

/**
 * Regras por entidade. O `satisfies` exige todas as colunas do modelo: coluna nova no schema não compila
 * enquanto alguém não decidir se o valor dela pode ir para a auditoria.
 */
const ENTITY_FIELDS = {
  Circuit: {
    id: 'value',
    name: 'value',
    city: 'value',
    state: 'value',
    createdAt: 'value',
    updatedAt: 'ignored',
    // Autocadastro: o nome do circuito, quantas congregações vieram juntas e a origem.
    circuitName: 'value',
    congregations: 'value',
    selfSignup: 'value',
  } satisfies FieldRules<Circuit, 'circuitName' | 'congregations' | 'selfSignup'>,

  Congregation: {
    id: 'value',
    code: 'value',
    name: 'value',
    email: 'name-only',
    city: 'value',
    isActive: 'value',
    circuitId: 'value',
    createdAt: 'value',
    updatedAt: 'ignored',
  } satisfies FieldRules<Congregation>,

  UserCongregation: {
    id: 'value',
    userId: 'value',
    congregationId: 'value',
    role: 'value',
    createdAt: 'value',
    invitationId: 'value',
  } satisfies FieldRules<UserCongregation, 'invitationId'>,

  User: {
    id: 'value',
    name: 'name-only',
    email: 'name-only',
    phone: 'name-only',
    passwordHash: 'name-only',
    sessionVersion: 'value',
    role: 'value',
    isActive: 'value',
    mustChangePassword: 'value',
    termsAcceptedAt: 'value',
    termsVersion: 'value',
    passwordChangedAt: 'value',
    circuitId: 'value',
    congregationId: 'value',
    createdAt: 'value',
    updatedAt: 'ignored',
    invitationId: 'value',
    passwordReset: 'value',
    sessionsRevoked: 'value',
    revokeOtherSessions: 'value',
    revokedSessionsCount: 'value',
  } satisfies FieldRules<
    User,
    'invitationId' | 'passwordReset' | 'sessionsRevoked' | 'revokeOtherSessions' | 'revokedSessionsCount'
  >,

  Passenger: {
    id: 'value',
    name: 'name-only',
    // A cifra muda a cada gravação, mesmo com o RG igual; quem diz se o RG mudou é o `rgHash`.
    rgEncrypted: 'ignored',
    rgHash: 'name-only',
    phone: 'name-only',
    observations: 'name-only',
    congregationId: 'value',
    createdAt: 'value',
    updatedAt: 'ignored',
    source: 'value',
  } satisfies FieldRules<Passenger, 'source'>,

  Event: {
    id: 'value',
    title: 'value',
    type: 'value',
    ticketPrice: 'value',
    status: 'value',
    allCongregations: 'value',
    registrationDeadline: 'value',
    paymentDeadline: 'value',
    publishedAt: 'value',
    registrationClosedAt: 'value',
    cancelledAt: 'value',
    cancelledById: 'value',
    venue: 'value',
    address: 'value',
    city: 'value',
    state: 'value',
    observations: 'name-only',
    circuitId: 'value',
    createdById: 'value',
    createdAt: 'value',
    updatedAt: 'ignored',
    duplicatedFromEventId: 'value',
    participatingCongregations: { nested: 'EventCongregation' },
    eventDays: { nested: 'EventDay' },
    buses: { nested: 'Bus' },
  } satisfies FieldRules<Event, 'duplicatedFromEventId' | 'participatingCongregations' | 'eventDays' | 'buses'>,

  EventDay: {
    id: 'value',
    dayNumber: 'value',
    date: 'value',
    // Rótulo montado pelo sistema a partir do número e da data.
    label: 'value',
    departureTime: 'value',
    returnTime: 'value',
    status: 'value',
    eventId: 'value',
    renumberedDays: { nested: 'RenumberedDay' },
    buses: { nested: 'Bus' },
  } satisfies FieldRules<EventDay, 'renumberedDays' | 'buses'>,

  Bus: {
    id: 'value',
    number: 'value',
    capacity: 'value',
    label: 'value',
    eventDayId: 'value',
    createdAt: 'value',
    updatedAt: 'ignored',
    eventId: 'value',
  } satisfies FieldRules<Bus, 'eventId'>,

  CongregationEventStatus: {
    id: 'value',
    status: 'value',
    congregationId: 'value',
    eventId: 'value',
    finalizedById: 'value',
    finalizedAt: 'value',
    createdAt: 'value',
  } satisfies FieldRules<CongregationEventStatus>,

  EventPassenger: {
    id: 'value',
    totalAmount: 'value',
    paidAmount: 'value',
    paymentStatus: 'value',
    exemptionReason: 'name-only',
    observations: 'name-only',
    eventId: 'value',
    passengerId: 'value',
    congregationId: 'value',
    registeredById: 'value',
    createdAt: 'value',
    updatedAt: 'ignored',
    dayIds: 'value',
    source: 'value',
    eventPassengerDays: { nested: 'EventPassengerDay' },
  } satisfies FieldRules<EventPassenger, 'dayIds' | 'source' | 'eventPassengerDays'>,

  EventPassengerDay: {
    id: 'value',
    checkedIn: 'value',
    checkedInAt: 'value',
    eventPassengerId: 'value',
    eventDayId: 'value',
    busId: 'value',
    seatNumber: 'value',
  } satisfies FieldRules<EventPassengerDay>,

  Payment: {
    id: 'value',
    amount: 'value',
    paidAt: 'value',
    observations: 'name-only',
    eventPassengerId: 'value',
    registeredById: 'value',
    createdAt: 'value',
  } satisfies FieldRules<Payment>,

  Refund: {
    id: 'value',
    amount: 'value',
    refundedAt: 'value',
    observations: 'name-only',
    eventId: 'value',
    congregationId: 'value',
    registeredById: 'value',
    createdAt: 'value',
  } satisfies FieldRules<Refund>,

  Expense: {
    id: 'value',
    description: 'name-only',
    amount: 'value',
    category: 'value',
    incurredAt: 'value',
    observations: 'name-only',
    eventId: 'value',
    registeredById: 'value',
    createdAt: 'value',
    updatedAt: 'ignored',
    deletedAt: 'value',
  } satisfies FieldRules<Expense>,

  Invitation: {
    id: 'value',
    name: 'name-only',
    email: 'name-only',
    phone: 'name-only',
    role: 'value',
    tokenHash: 'ignored',
    expiresAt: 'value',
    usedAt: 'value',
    revokedAt: 'value',
    declinedAt: 'value',
    declineReason: 'name-only',
    renewalRequestedAt: 'value',
    circuitId: 'value',
    congregationId: 'value',
    createdById: 'value',
    createdAt: 'value',
    action: 'value',
  } satisfies FieldRules<Invitation, 'action'>,
} as const;

/** Exportação de arquivo: não altera registro nenhum, só diz o que saiu e em que recorte. */
const EXPORT_FIELDS = {
  EventPassengerPdf: {
    eventId: 'value',
    circuitId: 'value',
    congregationId: 'value',
    variant: 'value',
    totalPassengers: 'value',
    format: 'value',
  },
  EventPassengerXlsx: {
    eventId: 'value',
    circuitId: 'value',
    congregationId: 'value',
    variant: 'value',
    totalPassengers: 'value',
    format: 'value',
  },
  EventPayments: {
    eventId: 'value',
    circuitId: 'value',
    congregationId: 'value',
    format: 'value',
    totalRows: 'value',
  },
  PaymentReceipt: { eventId: 'value', circuitId: 'value', congregationId: 'value', totalReceived: 'value' },
  FinancialReport: {
    form: 'value',
    eventId: 'value',
    circuitId: 'value',
    totalReceived: 'value',
    totalExpenses: 'value',
  },
  FinancialSummary: { eventId: 'value', circuitId: 'value', format: 'value', totalCongregations: 'value' },
  RefundsSummary: { eventId: 'value', circuitId: 'value', format: 'value', totalCongregations: 'value' },
} as const;

/** Formas que só aparecem dentro de outro registro. */
const NESTED_FIELDS = {
  EventCongregation: {
    id: 'value',
    eventId: 'value',
    congregationId: 'value',
    createdAt: 'value',
  } satisfies FieldRules<EventCongregation>,
  RenumberedDay: { id: 'value', from: { nested: 'DayPosition' }, to: { nested: 'DayPosition' } },
  DayPosition: { dayNumber: 'value', label: 'value' },
} as const;

const AUDIT_FIELDS = { ...ENTITY_FIELDS, ...EXPORT_FIELDS, ...NESTED_FIELDS };

export type AuditEntity = keyof typeof ENTITY_FIELDS;
export type AuditExportEntity = keyof typeof EXPORT_FIELDS;
export type AuditShape = AuditEntity | AuditExportEntity | keyof typeof NESTED_FIELDS;

/** Campos aceitos por entidade. O valor é livre porque quem decide o que sai é a regra, não o tipo. */
export type AuditSnapshot<TShape extends AuditShape> = {
  readonly [TField in keyof (typeof AUDIT_FIELDS)[TShape]]?: unknown;
};

function isAuditShape(name: string): name is AuditShape {
  return Object.hasOwn(AUDIT_FIELDS, name);
}

/** `undefined` para nome que não é de nenhuma forma conhecida (só acontece em registro antigo). */
export function findAuditFieldRules(shape: string): ReadonlyMap<string, AuditFieldRule> | undefined {
  return isAuditShape(shape) ? new Map(Object.entries<AuditFieldRule>(AUDIT_FIELDS[shape])) : undefined;
}
