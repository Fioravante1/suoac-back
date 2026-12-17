import { ForbiddenException } from '@nestjs/common';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { EVENT_ERROR_CODES } from '../common/exceptions/field-error.util';
import {
  assertCongregationParticipates,
  buildParticipatingEventFilter,
  extractParticipatingCongregationIds,
  isCongregationParticipating,
  pickParticipatingCongregationId,
  userParticipatesInEvent,
} from './event-participation.util';

function buildUser(overrides: Partial<JwtPayload> = {}): JwtPayload {
  return {
    sub: 'u1',
    email: 'coord@suoac.org',
    role: 'CONGREGATION_COORDINATOR',
    circuitId: 'circuit-1',
    congregationId: 'cong-1',
    ...overrides,
  };
}

describe('event-participation.util', () => {
  describe('buildParticipatingEventFilter', () => {
    it('deve retornar filtro vazio para papéis de circuito', () => {
      expect(buildParticipatingEventFilter(buildUser({ role: 'CIRCUIT_COORDINATOR', congregationId: null }))).toEqual(
        {},
      );
      expect(buildParticipatingEventFilter(buildUser({ role: 'CIRCUIT_ASSISTANT', congregationId: null }))).toEqual({});
    });

    it('deve filtrar por allCongregations ou participação explícita de qualquer congregação do usuário', () => {
      const user = buildUser({
        congregationId: 'cong-1',
        congregationIds: ['cong-1', 'cong-2'],
      });

      expect(buildParticipatingEventFilter(user)).toEqual({
        OR: [
          { allCongregations: true },
          { participatingCongregations: { some: { congregationId: { in: ['cong-1', 'cong-2'] } } } },
        ],
      });
    });

    it('deve retornar filtro impossível quando usuário de congregação não tem vínculo', () => {
      const user = buildUser({ congregationId: null, congregationIds: [] });

      expect(buildParticipatingEventFilter(user)).toEqual({ id: { in: [] } });
    });
  });

  describe('isCongregationParticipating', () => {
    it('deve retornar true quando allCongregations é true ou omitido', () => {
      expect(isCongregationParticipating({ allCongregations: true }, 'cong-x')).toBe(true);
      expect(isCongregationParticipating({}, 'cong-x')).toBe(true);
    });

    it('deve verificar participação explícita quando allCongregations é false', () => {
      const event = {
        allCongregations: false,
        participatingCongregations: [{ congregationId: 'cong-1' }, { congregationId: 'cong-2' }],
      };

      expect(isCongregationParticipating(event, 'cong-1')).toBe(true);
      expect(isCongregationParticipating(event, 'cong-3')).toBe(false);
    });
  });

  describe('userParticipatesInEvent', () => {
    it('deve permitir papéis de circuito mesmo com lista explícita', () => {
      const event = { allCongregations: false, participatingCongregations: [{ congregationId: 'cong-2' }] };

      expect(userParticipatesInEvent(event, buildUser({ role: 'CIRCUIT_COORDINATOR', congregationId: null }))).toBe(
        true,
      );
    });

    it('deve permitir usuário multi-congregação quando ao menos uma de suas congregações participa', () => {
      const event = { allCongregations: false, participatingCongregations: [{ congregationId: 'cong-2' }] };
      const user = buildUser({
        congregationId: 'cong-1',
        congregationIds: ['cong-1', 'cong-2'],
      });

      expect(userParticipatesInEvent(event, user)).toBe(true);
    });

    it('deve negar usuário de congregação quando nenhuma de suas congregações participa', () => {
      const event = { allCongregations: false, participatingCongregations: [{ congregationId: 'cong-2' }] };

      expect(userParticipatesInEvent(event, buildUser({ congregationId: 'cong-1' }))).toBe(false);
    });

    it('deve negar usuário de congregação órfão mesmo em evento allCongregations=true', () => {
      const event = { allCongregations: true };

      expect(userParticipatesInEvent(event, buildUser({ congregationId: null, congregationIds: [] }))).toBe(false);
    });
  });

  describe('pickParticipatingCongregationId', () => {
    it('deve priorizar a congregação preferida quando ela participa', () => {
      const event = {
        allCongregations: false,
        participatingCongregations: [{ congregationId: 'cong-1' }, { congregationId: 'cong-2' }],
      };

      expect(pickParticipatingCongregationId(event, ['cong-1', 'cong-2'], 'cong-2')).toBe('cong-2');
    });

    it('deve escolher outra congregação participante quando a preferida não participa', () => {
      const event = {
        allCongregations: false,
        participatingCongregations: [{ congregationId: 'cong-2' }],
      };

      expect(pickParticipatingCongregationId(event, ['cong-1', 'cong-2'], 'cong-1')).toBe('cong-2');
    });

    it('deve retornar null quando nenhuma congregação do usuário participa', () => {
      const event = {
        allCongregations: false,
        participatingCongregations: [{ congregationId: 'cong-3' }],
      };

      expect(pickParticipatingCongregationId(event, ['cong-1', 'cong-2'], 'cong-1')).toBeNull();
    });
  });

  describe('assertCongregationParticipates', () => {
    it('não deve lançar erro quando a congregação participa', () => {
      const event = { allCongregations: false, participatingCongregations: [{ congregationId: 'cong-1' }] };

      expect(() => assertCongregationParticipates(event, 'cong-1')).not.toThrow();
    });

    it('deve lançar 403 com CONGREGATION_NOT_PARTICIPATING quando a congregação não participa', () => {
      const event = { allCongregations: false, participatingCongregations: [{ congregationId: 'cong-2' }] };

      let caught: unknown;
      try {
        assertCongregationParticipates(event, 'cong-1');
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ForbiddenException);
      expect((caught as ForbiddenException).getResponse()).toMatchObject({
        statusCode: 403,
        code: EVENT_ERROR_CODES.CONGREGATION_NOT_PARTICIPATING,
      });
    });
  });

  describe('extractParticipatingCongregationIds', () => {
    it('deve retornar lista vazia quando allCongregations é true', () => {
      expect(
        extractParticipatingCongregationIds({
          allCongregations: true,
          participatingCongregations: [{ congregationId: 'cong-1' }],
        }),
      ).toEqual([]);
    });

    it('deve retornar UUIDs ordenados quando allCongregations é false', () => {
      expect(
        extractParticipatingCongregationIds({
          allCongregations: false,
          participatingCongregations: [{ congregationId: 'cong-b' }, { congregationId: 'cong-a' }],
        }),
      ).toEqual(['cong-a', 'cong-b']);
    });
  });
});
