import type { Prisma } from '../generated/prisma/client';
import { findAuditFieldRules, type AuditFieldRule, type AuditShape, type AuditSnapshot } from './audit-fields';

type JsonValue = Prisma.InputJsonValue | null;
type FieldRules = ReadonlyMap<string, AuditFieldRule>;

/** Quem agiu quando não foi uma pessoa com conta. */
export type AuditActor = AuditSystemActor | AuditInviteeActor;

/** A pessoa convidada, pelo link do convite: ainda não tem conta, e o convite é o próprio registro. */
export interface AuditInviteeActor {
  type: 'INVITEE';
}

export interface AuditSystemActor {
  type: 'SYSTEM';
  job: string;
  reason?: string;
  retentionYears?: number;
}

export interface AuditDetailsInput<TShape extends AuditShape> {
  oldValues?: AuditSnapshot<TShape> | null;
  newValues?: AuditSnapshot<TShape> | null;
  actor?: AuditActor;
}

/**
 * Monta o `details` só com o que as regras do campo permitem. É lista de permissão: campo sem regra é
 * descartado, então um `include` a mais na consulta não leva dado pessoal para a auditoria.
 */
export function buildAuditDetails<TShape extends AuditShape>(
  shape: TShape,
  { oldValues, newValues, actor }: AuditDetailsInput<TShape>,
): Prisma.InputJsonObject {
  const rules = findAuditFieldRules(shape) ?? new Map<string, AuditFieldRule>();

  return {
    oldValues: oldValues ? pickAllowedValues(rules, oldValues) : null,
    newValues: newValues ? pickAllowedValues(rules, newValues) : null,
    ...(oldValues && newValues && { changedFields: listChangedFields(rules, oldValues, newValues) }),
    ...(actor && { actor: { ...actor } }),
  };
}

/**
 * Nomes dos campos presentes nos dois lados com valor diferente, inclusive os pessoais, cujo valor não é
 * gravado: é o que mostra que o celular mudou sem dizer qual era.
 */
export function listChangedFields(rules: FieldRules, oldValues: object, newValues: object): string[] {
  const before = new Map(Object.entries(oldValues));
  const after = new Map(Object.entries(newValues));

  return [...rules]
    .filter(([field, rule]) => {
      const oldValue = toComparable(field, rule, before.get(field));
      const newValue = toComparable(field, rule, after.get(field));

      return oldValue !== undefined && newValue !== undefined && oldValue !== newValue;
    })
    .map(([field]) => field);
}

function pickAllowedValues(rules: FieldRules, snapshot: object): Prisma.InputJsonObject {
  const entries = Object.entries(snapshot).flatMap(([field, value]) => {
    const allowed = applyRule(rules.get(field), value);

    return allowed === undefined ? [] : [[field, allowed] as const];
  });

  return Object.fromEntries(entries);
}

function applyRule(rule: AuditFieldRule | undefined, value: unknown): JsonValue | undefined {
  if (rule === undefined || rule === 'name-only' || rule === 'ignored') {
    return undefined;
  }

  return rule === 'value' ? toJsonScalar(value) : pickNested(rule.nested, value);
}

function pickNested(shape: AuditShape, value: unknown): JsonValue | undefined {
  if (value === null) {
    return null;
  }

  if (Array.isArray(value)) {
    return value.map((item) => pickNested(shape, item) ?? null);
  }

  const rules = findAuditFieldRules(shape);

  return rules && typeof value === 'object' ? pickAllowedValues(rules, value) : undefined;
}

/** Escalar, data, decimal ou lista deles. Objeto solto é descartado: só entra por regra `nested`. */
function toJsonScalar(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => toJsonScalar(item) ?? null);
  }

  if (hasToJson(value)) {
    return toJsonScalar(value.toJSON());
  }

  return undefined;
}

function toComparable(field: string, rule: AuditFieldRule, value: unknown): string | undefined {
  if (rule === 'ignored') {
    return undefined;
  }

  const json = rule === 'value' || rule === 'name-only' ? toJsonScalar(value) : applyRule(rule, value);

  if (json === undefined) {
    return undefined;
  }

  // Registro antigo guardava o celular com máscara de um lado e sem máscara do outro.
  return JSON.stringify(field === 'phone' && typeof json === 'string' ? json.replace(/\D/g, '') : json);
}

function hasToJson(value: unknown): value is { toJSON: () => unknown } {
  return value !== null && typeof value === 'object' && 'toJSON' in value && typeof value.toJSON === 'function';
}
