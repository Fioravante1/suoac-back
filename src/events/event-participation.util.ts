import { ForbiddenException } from '@nestjs/common';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { getUserCongregationIds, isCircuitRole } from '../common/authorization/circuit-ownership.util';
import { EVENT_ERROR_CODES, fieldErrorBody } from '../common/exceptions/field-error.util';
import type { Prisma } from '../generated/prisma/client';

export interface EventParticipationShape {
  allCongregations?: boolean;
  participatingCongregations?: ReadonlyArray<{ congregationId: string }>;
}

/**
 * Include padrão das participações explícitas para carregar em queries de evento.
 * Mantém a ordem determinística por `congregationId`.
 */
export const EVENT_PARTICIPATING_CONGREGATIONS = {
  participatingCongregations: {
    select: { congregationId: true },
    orderBy: { congregationId: 'asc' },
  },
} as const satisfies Prisma.EventInclude;

/**
 * Filtro Prisma para garantir que papéis de congregação só enxerguem eventos em que
 * ao menos uma de suas congregações participa. Papéis de circuito veem tudo.
 */
export function buildParticipatingEventFilter(user: JwtPayload): Prisma.EventWhereInput {
  if (isCircuitRole(user.role)) {
    return {};
  }

  const userCongregationIds = getUserCongregationIds(user);

  if (userCongregationIds.length === 0) {
    return { id: { in: [] } };
  }

  return {
    OR: [
      { allCongregations: true },
      { participatingCongregations: { some: { congregationId: { in: userCongregationIds } } } },
    ],
  };
}

/** Informa se uma congregação específica participa do evento. */
export function isCongregationParticipating(event: EventParticipationShape, congregationId: string): boolean {
  if (event.allCongregations !== false) {
    return true;
  }

  const participants = event.participatingCongregations ?? [];
  return participants.some((entry) => entry.congregationId === congregationId);
}

/** Informa se o usuário autenticado tem permissão de ver o evento conforme participação. */
export function userParticipatesInEvent(event: EventParticipationShape, user: JwtPayload): boolean {
  if (isCircuitRole(user.role)) {
    return true;
  }

  const userCongregationIds = getUserCongregationIds(user);
  if (userCongregationIds.length === 0) {
    return false;
  }

  if (event.allCongregations !== false) {
    return true;
  }

  return userCongregationIds.some((congregationId) => isCongregationParticipating(event, congregationId));
}

/**
 * Escolhe, entre as congregações permitidas do usuário (SUC-66), a primeira que participa
 * do evento — priorizando `preferredId` quando ela participa.
 */
export function pickParticipatingCongregationId(
  event: EventParticipationShape,
  allowedIds: readonly string[],
  preferredId?: string | null,
): string | null {
  if (preferredId && allowedIds.includes(preferredId) && isCongregationParticipating(event, preferredId)) {
    return preferredId;
  }

  return allowedIds.find((id) => isCongregationParticipating(event, id)) ?? null;
}

/** Lança 403 (`CONGREGATION_NOT_PARTICIPATING`) quando a congregação não participa do evento. */
export function assertCongregationParticipates(event: EventParticipationShape, congregationId: string): void {
  if (isCongregationParticipating(event, congregationId)) {
    return;
  }

  throw new ForbiddenException(
    fieldErrorBody(403, 'Esta congregação não participa deste evento', {
      code: EVENT_ERROR_CODES.CONGREGATION_NOT_PARTICIPATING,
    }),
  );
}

/** Devolve os UUIDs ordenados de participação explícita (`[]` quando todas participam). */
export function extractParticipatingCongregationIds(event: EventParticipationShape): string[] {
  if (event.allCongregations !== false) {
    return [];
  }

  return (event.participatingCongregations ?? []).map((entry) => entry.congregationId).sort();
}
