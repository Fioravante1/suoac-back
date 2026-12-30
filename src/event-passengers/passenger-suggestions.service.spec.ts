import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mockDeep, mockReset } from 'jest-mock-extended';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { EncryptionService } from '../common/encryption/encryption.service';
import type { Prisma, PrismaClient } from '../generated/prisma/client';
import { findLastEventsByPassengerIds } from '../passengers/passenger-last-event.util';
import { PrismaService } from '../prisma/prisma.service';
import { PassengerSuggestionsService } from './passenger-suggestions.service';

jest.mock('../passengers/passenger-last-event.util');

const EVENT_ID = 'event-1';
const CIRCUIT_ID = 'circuit-1';
const LAST_EVENT = { id: 'event-0', title: 'Congresso Felicidade Eterna', startDate: '2026-07-10' };

const CIRCUIT_USER: JwtPayload = {
  sub: 'user-1',
  email: 'circuito@suoac.test',
  role: 'CIRCUIT_COORDINATOR',
  circuitId: CIRCUIT_ID,
  congregationId: null,
};

const CONGREGATION_USER: JwtPayload = {
  ...CIRCUIT_USER,
  role: 'CONGREGATION_COORDINATOR',
  congregationId: 'congregation-1',
  congregationIds: ['congregation-1', 'congregation-2'],
};

function buildRow(overrides: object = {}): object {
  return {
    id: 'passenger-1',
    name: 'José Silva',
    rgEncrypted: 'cifrado',
    phone: '11977530630',
    congregationId: 'congregation-1',
    congregationName: 'Central',
    alreadyEnrolled: false,
    ...overrides,
  };
}

describe('PassengerSuggestionsService', () => {
  let service: PassengerSuggestionsService;
  const prismaMock = mockDeep<PrismaClient>();
  const encryptionMock = { hash: jest.fn((rg: string) => `hash:${rg}`), decrypt: jest.fn(() => '12345678X') };
  const findLastEventsMock = jest.mocked(findLastEventsByPassengerIds);

  beforeEach(async () => {
    mockReset(prismaMock);
    jest.clearAllMocks();
    findLastEventsMock.mockResolvedValue(new Map());
    prismaMock.$queryRaw.mockResolvedValue([buildRow()]);
    mockEvent();

    const moduleRef = await Test.createTestingModule({
      providers: [
        PassengerSuggestionsService,
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: EncryptionService, useValue: encryptionMock },
      ],
    }).compile();
    service = moduleRef.get(PassengerSuggestionsService);
  });

  function mockEvent(overrides: object = {}): void {
    prismaMock.event.findUnique.mockResolvedValue({
      circuitId: CIRCUIT_ID,
      status: 'OPEN',
      allCongregations: true,
      participatingCongregations: [],
      ...overrides,
    } as never);
  }

  function executedQuery(): { sql: string; values: unknown[] } {
    const [query] = prismaMock.$queryRaw.mock.calls[0] as unknown as [Prisma.Sql];
    return { sql: query.sql.replace(/\s+/g, ' '), values: query.values };
  }

  describe('acesso ao evento', () => {
    it('deve lançar 404 quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await expect(service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q: 'jose' })).rejects.toThrow(NotFoundException);
      expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
    });

    it('deve lançar 403 quando o evento é de outro circuito', async () => {
      mockEvent({ circuitId: 'circuit-2' });

      await expect(service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q: 'jose' })).rejects.toThrow(ForbiddenException);
      expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
    });

    it.each([
      ['está em rascunho', { status: 'DRAFT' }],
      ['não tem a congregação do usuário', { allCongregations: false }],
    ])('deve lançar 404 para papel de congregação quando o evento %s', async (_case, event) => {
      mockEvent(event);

      await expect(service.findSuggestions(EVENT_ID, CONGREGATION_USER, { q: 'jose' })).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('escopo de congregação', () => {
    it('deve buscar no circuito inteiro para papel do circuito sem filtro', async () => {
      await service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q: 'jose' });

      const { sql, values } = executedQuery();
      expect(sql).toContain('c.circuit_id = ?::uuid');
      expect(values).toContain(CIRCUIT_ID);
      expect(sql).not.toContain('p.congregation_id = ANY');
    });

    it('deve filtrar pela congregação do circuito pedida', async () => {
      prismaMock.congregation.findUnique.mockResolvedValue({ circuitId: CIRCUIT_ID } as never);

      await service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q: 'jose', congregationId: 'congregation-9' });

      expect(executedQuery().sql).toContain('p.congregation_id = ANY(?::uuid[])');
      expect(executedQuery().values).toContainEqual(['congregation-9']);
    });

    it('deve lançar 404 quando a congregação pedida é de outro circuito', async () => {
      prismaMock.congregation.findUnique.mockResolvedValue({ circuitId: 'circuit-2' } as never);

      await expect(
        service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q: 'jose', congregationId: 'congregation-9' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('deve restringir o papel de congregação a todas as suas congregações', async () => {
      await service.findSuggestions(EVENT_ID, CONGREGATION_USER, { q: 'jose' });

      expect(executedQuery().sql).toContain('p.congregation_id = ANY(?::uuid[])');
      expect(executedQuery().values).toContainEqual(['congregation-1', 'congregation-2']);
    });

    it('deve lançar 403 quando o papel de congregação pede outra congregação', async () => {
      await expect(
        service.findSuggestions(EVENT_ID, CONGREGATION_USER, { q: 'jose', congregationId: 'congregation-9' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('deve lançar 403 quando o papel de congregação não tem vínculo', async () => {
      const user = { ...CONGREGATION_USER, congregationId: null, congregationIds: [] };

      await expect(service.findSuggestions(EVENT_ID, user, { q: 'jose' })).rejects.toThrow(ForbiddenException);
    });
  });

  describe('busca', () => {
    it('deve comparar o nome sem acentos nem maiúsculas dos dois lados, para "jose" achar "José"', async () => {
      await service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q: 'jose' });

      const { sql, values } = executedQuery();
      expect(sql).toMatch(/translate\(lower\(.*p\.name/);
      expect(sql).toMatch(/translate\(lower\(.*\?::text/);
      expect(values).toContain('jose');
      expect(encryptionMock.hash).not.toHaveBeenCalled();
    });

    it('deve normalizar em NFC o nome gravado e o termo, para "joao" achar "Joa\u0303o"', async () => {
      await service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q: 'joao' });

      const { sql } = executedQuery();
      expect(sql).toContain('lower(normalize(p.name, NFC))');
      expect(sql).toContain('lower(normalize(?::text, NFC))');
    });

    it.each(['1.2.34', '123-4', '1234'])('deve buscar o RG curto "%s" pelo hash da forma canônica', async (q) => {
      await service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q });

      const { sql, values } = executedQuery();
      expect(sql).toContain('p.rg_hash = ?');
      expect(values).toContain('hash:1234');
    });

    it('deve buscar por RG ou por nome quando o termo é um RG curto sem pontuação', async () => {
      await service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q: '1234' });

      expect(executedQuery().sql).toMatch(/AND \(p\.rg_hash = \? OR strpos\(.+\) > 0\) ORDER BY/);
    });

    it.each(['12.345.678-x', '12345678X'])('deve buscar o RG "%s" pelo hash do valor normalizado', async (q) => {
      await service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q });

      const { sql, values } = executedQuery();
      expect(sql).toContain('p.rg_hash = ?');
      expect(sql).not.toContain('strpos');
      expect(values).toContain('hash:12345678X');
    });

    it('deve ordenar por não inscritos, prefixo, nome e id', async () => {
      await service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q: 'jose' });

      expect(executedQuery().sql).toMatch(
        /ORDER BY "alreadyEnrolled" ASC, \(strpos\(.+\) = 1\) DESC, lower\(p\.name\) ASC, p\.id ASC LIMIT \?/,
      );
    });

    it.each([
      [undefined, 5],
      [12, 12],
    ])('deve limitar o resultado (limit=%s → %s)', async (limit, expected) => {
      await service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q: 'jose', limit });

      expect(executedQuery().values.at(-1)).toBe(expected);
    });

    it('não deve registrar o termo buscado, o RG nem o hash nos logs', async () => {
      const spies = (['debug', 'log', 'warn'] as const).map((level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation(),
      );

      await service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q: '12.345.678-X' });

      const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
      spies.forEach((spy) => spy.mockRestore());
      expect(logged).toContain(EVENT_ID);
      expect(logged).not.toMatch(/12\.345\.678|12345678|hash:/);
    });
  });

  describe('resposta', () => {
    it('deve devolver RG aberto, telefone com máscara, congregação e último evento ao papel do circuito', async () => {
      findLastEventsMock.mockResolvedValue(new Map([['passenger-1', LAST_EVENT]]));

      const result = await service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q: 'jose' });

      expect(findLastEventsMock).toHaveBeenCalledWith(prismaMock, ['passenger-1'], EVENT_ID);
      expect(result).toEqual([
        {
          passengerId: 'passenger-1',
          name: 'José Silva',
          rg: '12345678X',
          phone: '11 97753-0630',
          congregationId: 'congregation-1',
          congregationName: 'Central',
          lastEvent: LAST_EVENT,
          alreadyEnrolled: false,
        },
      ]);
    });

    it('deve devolver lastEvent nulo para quem nunca viajou', async () => {
      const [suggestion] = await service.findSuggestions(EVENT_ID, CIRCUIT_USER, { q: 'jose' });

      expect(suggestion?.lastEvent).toBeNull();
    });

    it('deve marcar o inscrito por outra congregação sem dizer qual ao papel de congregação', async () => {
      prismaMock.$queryRaw.mockResolvedValue([buildRow({ alreadyEnrolled: true })]);

      const result = await service.findSuggestions(EVENT_ID, CONGREGATION_USER, { q: 'jose' });

      expect(executedQuery().sql).toContain('enrolled.rg_hash = p.rg_hash');
      expect(result).toEqual([
        {
          passengerId: 'passenger-1',
          name: 'José Silva',
          rg: '12345678X',
          phone: '11 97753-0630',
          congregationId: 'congregation-1',
          lastEvent: null,
          alreadyEnrolled: true,
        },
      ]);
    });
  });
});
