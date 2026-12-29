import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import {
  checkCircuitOwnership,
  getUserCongregationIds,
  isCircuitRole,
} from '../common/authorization/circuit-ownership.util';
import { resolveCongregationScope } from '../common/authorization/congregation-scope.util';
import { EncryptionService } from '../common/encryption/encryption.service';
import { formatPhone } from '../common/phone/phone.util';
import { isRgFormat, isShortRgFormat, normalizeRg } from '../common/validators/rg.util';
import { EVENT_PARTICIPATING_CONGREGATIONS, userParticipatesInEvent } from '../events/event-participation.util';
import { Prisma } from '../generated/prisma/client';
import { EventStatus } from '../generated/prisma/enums';
import { findLastEventsByPassengerIds } from '../passengers/passenger-last-event.util';
import { PrismaService } from '../prisma/prisma.service';
import type { PassengerSuggestionsQueryDto } from './dto/passenger-suggestions-query.dto';
import type { PassengerSuggestionResponse } from './interfaces/passenger-suggestion-response.interface';

const DEFAULT_LIMIT = 5;

interface SuggestionRow {
  id: string;
  name: string;
  rgEncrypted: string;
  phone: string | null;
  congregationId: string;
  congregationName: string;
  alreadyEnrolled: boolean;
}

interface SearchSql {
  matches: Prisma.Sql;
  /** Critério de ordenação já com a vírgula; vazio na busca por RG, que não tem prefixo. */
  prefixFirst: Prisma.Sql;
}

/**
 * Texto sem acento e em minúsculas: o banco não tem a extensão `unaccent`. O NFC vem antes porque o nome
 * é gravado como chegou, e o `translate` só reconhece a letra já junta do acento.
 */
function foldedSql(text: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`translate(lower(normalize(${text}, NFC)),'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn')`;
}

/** Sugestões do Novo passageiro. O termo buscado é nome ou RG de alguém: nunca vai para o log. */
@Injectable()
export class PassengerSuggestionsService {
  private readonly logger = new Logger(PassengerSuggestionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
  ) {}

  async findSuggestions(
    eventId: string,
    user: JwtPayload,
    query: PassengerSuggestionsQueryDto,
  ): Promise<PassengerSuggestionResponse[]> {
    const circuitId = await this.loadVisibleEventCircuit(eventId, user);
    const congregationIds = await this.resolveCongregationIds(user, circuitId, query.congregationId);
    const limit = query.limit ?? DEFAULT_LIMIT;

    this.logger.debug(
      `Buscando sugestões de passageiros — eventId=${eventId}, congregationIds=${congregationIds?.join(',') ?? 'all'}, limit=${limit}`,
    );

    const rows = await this.searchPassengers(eventId, circuitId, congregationIds, query.q, limit);
    const lastEvents = await findLastEventsByPassengerIds(
      this.prisma.client,
      rows.map(({ id }) => id),
      eventId,
    );
    const showCongregationName = isCircuitRole(user.role);

    return rows.map((row) => ({
      passengerId: row.id,
      name: row.name,
      rg: this.encryption.decrypt(row.rgEncrypted),
      phone: formatPhone(row.phone),
      congregationId: row.congregationId,
      ...(showCongregationName && { congregationName: row.congregationName }),
      lastEvent: lastEvents.get(row.id) ?? null,
      alreadyEnrolled: row.alreadyEnrolled,
    }));
  }

  /** Mesma visibilidade de `GET /events/:id`: rascunho e evento sem a congregação do usuário são 404. */
  private async loadVisibleEventCircuit(eventId: string, user: JwtPayload): Promise<string> {
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      select: { circuitId: true, status: true, allCongregations: true, ...EVENT_PARTICIPATING_CONGREGATIONS },
    });

    if (!event) {
      this.logger.warn(`Evento não encontrado — id=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    if (isCircuitRole(user.role)) {
      return event.circuitId;
    }

    if (getUserCongregationIds(user).length === 0) {
      throw new ForbiddenException('Usuário de congregação sem congregação vinculada');
    }

    if (event.status === EventStatus.DRAFT || !userParticipatesInEvent(event, user)) {
      this.logger.warn(`Acesso negado: evento não visível à congregação — id=${eventId}, role=${user.role}`);
      throw new NotFoundException('Evento não encontrado');
    }

    return event.circuitId;
  }

  /**
   * `undefined` é o circuito inteiro. Sem filtro, o papel de congregação busca em todas as suas, e não
   * só na principal, que é o que `resolveCongregationScope` devolveria.
   */
  private async resolveCongregationIds(
    user: JwtPayload,
    circuitId: string,
    requestedId?: string,
  ): Promise<string[] | undefined> {
    if (!isCircuitRole(user.role) && !requestedId) {
      return getUserCongregationIds(user);
    }

    const congregationId = await resolveCongregationScope(this.prisma, user, circuitId, requestedId);

    return congregationId ? [congregationId] : undefined;
  }

  private async searchPassengers(
    eventId: string,
    circuitId: string,
    congregationIds: string[] | undefined,
    term: string,
    limit: number,
  ): Promise<SuggestionRow[]> {
    const { matches, prefixFirst } = this.buildSearch(term);
    const congregationFilter = congregationIds
      ? Prisma.sql`AND p.congregation_id = ANY(${congregationIds}::uuid[])`
      : Prisma.empty;

    // Comparar o RG cobre os dois casos de inscrito: este cadastro e o da mesma pessoa em outra congregação.
    return this.prisma.client.$queryRaw<SuggestionRow[]>(Prisma.sql`
      SELECT p.id, p.name, p.rg_encrypted AS "rgEncrypted", p.phone,
        p.congregation_id AS "congregationId", c.name AS "congregationName",
        EXISTS (
          SELECT 1 FROM event_passengers ep
          JOIN passengers enrolled ON enrolled.id = ep.passenger_id
          WHERE ep.event_id = ${eventId}::uuid AND enrolled.rg_hash = p.rg_hash
        ) AS "alreadyEnrolled"
      FROM passengers p
      JOIN congregations c ON c.id = p.congregation_id
      WHERE c.circuit_id = ${circuitId}::uuid ${congregationFilter} AND ${matches}
      ORDER BY "alreadyEnrolled" ASC, ${prefixFirst} lower(p.name) ASC, p.id ASC
      LIMIT ${limit}
    `);
  }

  private buildSearch(term: string): SearchSql {
    if (isRgFormat(term)) {
      return { matches: this.rgEqualsSql(term), prefixFirst: Prisma.empty };
    }

    // `strpos` em vez de LIKE: `%` e `_` digitados são texto, não curinga.
    const position = Prisma.sql`strpos(${foldedSql(Prisma.sql`p.name`)}, ${foldedSql(Prisma.sql`${term}::text`)})`;

    if (isShortRgFormat(term)) {
      const rgEquals = this.rgEqualsSql(term);
      return {
        matches: Prisma.sql`(${rgEquals} OR ${position} > 0)`,
        prefixFirst: Prisma.sql`(${rgEquals} OR ${position} = 1) DESC,`,
      };
    }

    return { matches: Prisma.sql`${position} > 0`, prefixFirst: Prisma.sql`(${position} = 1) DESC,` };
  }

  private rgEqualsSql(term: string): Prisma.Sql {
    return Prisma.sql`p.rg_hash = ${this.encryption.hash(normalizeRg(term))}`;
  }
}
