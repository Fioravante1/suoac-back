import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { checkCircuitOwnership, isCircuitRole } from '../common/authorization/circuit-ownership.util';
import { UserRole } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import type { UpdateCircuitDto } from './dto/update-circuit.dto';
import type {
  CircuitAssistantSummary,
  CircuitResponse,
  OwnCircuitResponse,
} from './interfaces/circuit-response.interface';
import type { CircuitSummaryResponse } from './interfaces/circuit-summary-response.interface';

const CIRCUIT_SELECT = {
  id: true,
  name: true,
  city: true,
  state: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class CircuitsService {
  private readonly logger = new Logger(CircuitsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
  ) {}

  async findOwn(user: JwtPayload): Promise<OwnCircuitResponse> {
    this.logger.debug(`Buscando circuito do usuário — circuitId=${user.circuitId}`);

    const [circuit, congregationCount, assistants] = await Promise.all([
      this.prisma.client.circuit.findUnique({
        where: { id: user.circuitId },
        select: CIRCUIT_SELECT,
      }),
      this.prisma.client.congregation.count({ where: { circuitId: user.circuitId, isActive: true } }),
      this.findActiveAssistants(user),
    ]);

    if (!circuit) {
      this.logger.warn(`Circuito do usuário não encontrado — circuitId=${user.circuitId}`);
      throw new NotFoundException('Circuito não encontrado');
    }

    return {
      ...this.toResponse(circuit),
      congregationCount,
      assistants,
    };
  }

  /**
   * Os papéis da congregação não veem os assistentes: o menu deles não os mostra, e a API não
   * entrega o que a tela não usa. O schema não impede mais de um assistente; a ordem fixa mantém a
   * lista estável entre chamadas.
   */
  private async findActiveAssistants(user: JwtPayload): Promise<CircuitAssistantSummary[]> {
    if (!isCircuitRole(user.role)) {
      return [];
    }

    const assistants = await this.prisma.client.user.findMany({
      where: { circuitId: user.circuitId, role: UserRole.CIRCUIT_ASSISTANT, isActive: true },
      select: { id: true, name: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    return assistants.map(({ id, name }) => ({ id, name }));
  }

  async findOne(id: string, user: JwtPayload): Promise<CircuitResponse> {
    const circuit = await this.prisma.client.circuit.findUnique({
      where: { id },
      select: CIRCUIT_SELECT,
    });

    if (!circuit) {
      this.logger.warn(`Circuito não encontrado — id=${id}`);
      throw new NotFoundException('Circuito não encontrado');
    }

    checkCircuitOwnership(user, circuit.id);

    return this.toResponse(circuit);
  }

  async getSummary(circuitId: string, user: JwtPayload, now: Date = new Date()): Promise<CircuitSummaryResponse> {
    if (!isCircuitRole(user.role)) {
      throw new ForbiddenException('Apenas papéis do circuito podem consultar o resumo');
    }
    await this.findOne(circuitId, user);
    this.logger.debug(`Consultando resumo do circuito — circuitId=${circuitId}`);
    const [activeCongregationCount, activeCoordinatorCount, pendingInvitationCount] = await Promise.all([
      this.prisma.client.congregation.count({ where: { circuitId, isActive: true } }),
      this.prisma.client.user.count({ where: { circuitId, role: UserRole.CONGREGATION_COORDINATOR, isActive: true } }),
      this.prisma.client.invitation.count({
        where: { circuitId, usedAt: null, revokedAt: null, declinedAt: null, expiresAt: { gt: now } },
      }),
    ]);
    return { activeCongregationCount, activeCoordinatorCount, pendingInvitationCount };
  }

  async update(id: string, dto: UpdateCircuitDto, user: JwtPayload): Promise<CircuitResponse> {
    const existing = await this.findOne(id, user);
    const name = dto.name?.trim().toUpperCase();

    const record = await this.prisma.client.circuit.update({
      where: { id },
      data: {
        ...(name !== undefined && { name }),
        ...(dto.city !== undefined && { city: dto.city }),
        ...(dto.state !== undefined && { state: dto.state.toUpperCase() }),
      },
      select: CIRCUIT_SELECT,
    });
    const circuit = this.toResponse(record);

    this.logger.log(`Circuito atualizado — id=${id}`);

    void this.auditLogService
      .log('UPDATE', 'Circuit', id, user.sub, {
        oldValues: existing as unknown as Record<string, unknown>,
        newValues: circuit as unknown as Record<string, unknown>,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: id }, 'Falha ao gravar audit log'));

    return circuit;
  }

  async remove(id: string, user: JwtPayload): Promise<void> {
    const existing = await this.findOne(id, user);

    // Gravar ANTES do delete — cascade Circuit → User → AuditLog pode destruir o executor
    try {
      await this.auditLogService.log('DELETE', 'Circuit', id, user.sub, {
        oldValues: existing as unknown as Record<string, unknown>,
        newValues: null,
        actor: this.toAuditActor(user),
      });
    } catch (err: unknown) {
      this.logger.error({ err, entityId: id }, 'Falha ao gravar audit log');
    }

    await this.prisma.client.circuit.delete({
      where: { id },
    });

    this.logger.warn(`Circuito removido (hard-delete) — id=${id}`);
  }

  private toAuditActor(user: JwtPayload): Record<string, unknown> {
    return {
      userId: user.sub,
      email: user.email,
      role: user.role,
      circuitId: user.circuitId,
      congregationId: user.congregationId,
    };
  }

  private toResponse(circuit: CircuitResponse): CircuitResponse {
    return {
      id: circuit.id,
      name: circuit.name,
      city: circuit.city,
      state: circuit.state,
      createdAt: circuit.createdAt,
      updatedAt: circuit.updatedAt,
    };
  }
}
