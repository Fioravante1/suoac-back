import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import {
  checkCircuitOwnership,
  checkCongregationPermission,
  isCircuitRole,
} from '../common/authorization/circuit-ownership.util';
import { lockEvent } from '../events/event-lock.util';
import {
  assertCongregationParticipates,
  EVENT_PARTICIPATING_CONGREGATIONS,
  extractParticipatingCongregationIds,
} from '../events/event-participation.util';
import type { CongregationEventStatus, Prisma } from '../generated/prisma/client';
import { CongregationListStatus, EventStatus, UserRole } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import type { UpdateCongregationEventStatusDto } from './dto/update-congregation-event-status.dto';
import type { CongregationEventStatusResponse } from './interfaces/congregation-event-status-response.interface';

@Injectable()
export class CongregationEventStatusService {
  private readonly logger = new Logger(CongregationEventStatusService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditRecorder: AuditRecorder,
  ) {}

  async findByEvent(eventId: string, user: JwtPayload): Promise<CongregationEventStatusResponse[]> {
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      include: EVENT_PARTICIPATING_CONGREGATIONS,
    });

    if (!event) {
      this.logger.warn(`Evento não encontrado — id=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    this.logger.debug(`Listando status de congregações — eventId=${eventId}`);

    const participatingIds = extractParticipatingCongregationIds(event);
    const congregations = await this.prisma.client.congregation.findMany({
      where: {
        circuitId: event.circuitId,
        isActive: true,
        ...(event.allCongregations === false && { id: { in: participatingIds } }),
      },
      orderBy: { name: 'asc' },
    });

    const statuses = await this.prisma.client.congregationEventStatus.findMany({
      where: { eventId },
    });

    const statusMap = new Map(statuses.map((s) => [s.congregationId, s]));

    return congregations.map((c) => {
      const status = statusMap.get(c.id);
      return this.toResponse(c, eventId, status ?? null);
    });
  }

  /** Consulta individual sem expor listas de outras congregações. */
  async findOne(eventId: string, congregationId: string, user: JwtPayload): Promise<CongregationEventStatusResponse> {
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      include: EVENT_PARTICIPATING_CONGREGATIONS,
    });

    if (!event) {
      this.logger.warn(`Evento não encontrado para consulta da lista — eventId=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    if (!isCircuitRole(user.role) && event.status === EventStatus.DRAFT) {
      this.logger.warn(`Evento não encontrado para consulta da lista — eventId=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCongregationPermission(user, congregationId, 'status da lista');

    const congregation = await this.prisma.client.congregation.findFirst({
      where: { id: congregationId, circuitId: event.circuitId, isActive: true },
    });

    if (!congregation) {
      this.logger.warn(
        `Congregação não encontrada ou inativa — congregationId=${congregationId}, circuitId=${event.circuitId}`,
      );
      throw new NotFoundException('Congregação não encontrada ou não pertence a este circuito');
    }

    assertCongregationParticipates(event, congregationId);

    const status = await this.prisma.client.congregationEventStatus.findUnique({
      where: { congregationId_eventId: { congregationId, eventId } },
    });

    this.logger.debug(`Consultando lista — eventId=${eventId}, congregationId=${congregationId}`);

    return this.toResponse(congregation, eventId, status);
  }

  async updateStatus(
    eventId: string,
    congregationId: string,
    user: JwtPayload,
    dto: UpdateCongregationEventStatusDto,
  ): Promise<CongregationEventStatusResponse> {
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      include: EVENT_PARTICIPATING_CONGREGATIONS,
    });

    if (!event) {
      this.logger.warn(`Evento não encontrado — id=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    if (user.role === UserRole.CONGREGATION_ASSISTANT) {
      throw new ForbiddenException(
        'Apenas o coordenador do arranjo de ônibus na congregação ou o circuito pode finalizar ou reabrir a lista',
      );
    }
    checkCongregationPermission(user, congregationId, 'lista');

    const congregation = await this.prisma.client.congregation.findFirst({
      where: { id: congregationId, circuitId: event.circuitId, isActive: true },
    });

    if (!congregation) {
      this.logger.warn(`Congregação não encontrada ou inativa — id=${congregationId}, circuitId=${event.circuitId}`);
      throw new NotFoundException('Congregação não encontrada ou não pertence a este circuito');
    }

    const { previous, record } = await this.prisma.client.$transaction((tx) =>
      this.changeStatus(tx, eventId, congregationId, dto.status, user.sub),
    );

    if (!previous && !record) {
      this.logger.debug(
        `Lista da congregação já estava pendente — eventId=${eventId}, congregationId=${congregationId}`,
      );
      return this.toResponse(congregation, eventId, null);
    }

    this.logger.log(
      `Lista da congregação ${record ? 'finalizada' : 'reaberta'} — eventId=${eventId}, congregationId=${congregationId}`,
    );

    return this.toResponse(congregation, eventId, record);
  }

  /**
   * Finaliza ou reabre a lista com o evento travado: uma importação em andamento termina antes, e a
   * que esperava a trava já encontra a lista finalizada. `record` nulo é a lista pendente.
   */
  private async changeStatus(
    tx: Prisma.TransactionClient,
    eventId: string,
    congregationId: string,
    status: CongregationListStatus,
    userId: string,
  ): Promise<{ previous: CongregationEventStatus | null; record: CongregationEventStatus | null }> {
    await lockEvent(tx, eventId);

    const event = await tx.event.findUnique({
      where: { id: eventId },
      include: EVENT_PARTICIPATING_CONGREGATIONS,
    });

    if (!event) {
      throw new NotFoundException('Evento não encontrado');
    }

    assertCongregationParticipates(event, congregationId);
    this.ensureEventOpen(event.status);

    const previous = await tx.congregationEventStatus.findUnique({
      where: { congregationId_eventId: { congregationId, eventId } },
    });

    if (status === CongregationListStatus.PENDING && !previous) {
      return { previous: null, record: null };
    }

    if (status === CongregationListStatus.PENDING) {
      await tx.congregationEventStatus.delete({ where: { id: previous!.id } });
      await this.auditRecorder.record(tx, {
        action: 'UPDATE',
        entity: 'CongregationEventStatus',
        entityId: previous!.id,
        userId,
        oldValues: previous,
        newValues: { status: CongregationListStatus.PENDING, eventId, congregationId },
      });

      return { previous, record: null };
    }

    const record = await tx.congregationEventStatus.upsert({
      where: { congregationId_eventId: { congregationId, eventId } },
      update: {
        status: CongregationListStatus.FINALIZED,
        finalizedById: userId,
        finalizedAt: new Date(),
      },
      create: {
        congregationId,
        eventId,
        status: CongregationListStatus.FINALIZED,
        finalizedById: userId,
        finalizedAt: new Date(),
      },
    });
    await this.auditRecorder.record(tx, {
      action: previous ? 'UPDATE' : 'CREATE',
      entity: 'CongregationEventStatus',
      entityId: record.id,
      userId,
      oldValues: previous,
      newValues: record,
    });

    return { previous, record };
  }

  /** Com o evento travado, passe o `tx` em `db`: a finalização usa a mesma trava e não muda até o fim dele. */
  async ensureNotFinalized(
    eventId: string,
    congregationId: string,
    user: JwtPayload,
    context: string,
    db: Prisma.TransactionClient = this.prisma.client,
  ): Promise<void> {
    if (isCircuitRole(user.role)) {
      return;
    }

    const status = await db.congregationEventStatus.findUnique({
      where: { congregationId_eventId: { congregationId, eventId } },
    });

    if (status?.status === CongregationListStatus.FINALIZED) {
      throw new UnprocessableEntityException(
        `A lista desta congregação já foi finalizada. Não é possível alterar ${context}`,
      );
    }
  }

  private toResponse(
    congregation: { id: string; name: string },
    eventId: string,
    status: {
      id: string;
      status: string;
      finalizedById: string | null;
      finalizedAt: Date | null;
      createdAt: Date;
    } | null,
  ): CongregationEventStatusResponse {
    return {
      id: status?.id ?? null,
      status: status?.status ?? CongregationListStatus.PENDING,
      congregationId: congregation.id,
      congregationName: congregation.name,
      eventId,
      finalizedById: status?.finalizedById ?? null,
      finalizedAt: status?.finalizedAt ?? null,
      createdAt: status?.createdAt ?? new Date(),
    };
  }

  private ensureEventOpen(status: string): void {
    if (status !== EventStatus.OPEN) {
      throw new UnprocessableEntityException(
        `Operação permitida apenas para eventos com status OPEN. Status atual: ${status}`,
      );
    }
  }
}
