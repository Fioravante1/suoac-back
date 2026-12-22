import { ConflictException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { checkCircuitOwnership, isCircuitRole } from '../common/authorization/circuit-ownership.util';
import { HashingService } from '../common/hashing/hashing.service';
import { normalizeEmail } from '../common/validators/email.transform';
import type { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import type { Prisma, User } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateUserDto } from './dto/create-user.dto';
import type { UpdateMyProfileDto } from './dto/update-my-profile.dto';
import type { UpdateUserDto } from './dto/update-user.dto';
import type { UserResponse } from './interfaces/user-response.interface';

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly hashing: HashingService,
    private readonly auditLogService: AuditLogService,
  ) {}

  async create(circuitId: string, dto: CreateUserDto, caller: JwtPayload): Promise<UserResponse> {
    await this.ensureCircuitExists(circuitId);
    await this.ensureCongregationBelongsToCircuit(dto.congregationId, circuitId);
    const email = normalizeEmail(dto.email);
    await this.ensureEmailUnique(email);

    const passwordHash = await this.hashing.hash(dto.password);

    const user = await this.prisma.client.user.create({
      data: {
        name: dto.name,
        email,
        phone: dto.phone ?? null,
        passwordHash,
        role: dto.role,
        circuitId,
        congregationId: dto.congregationId,
        ...(dto.congregationId
          ? {
              congregations: {
                create: {
                  congregationId: dto.congregationId,
                  role: dto.role,
                },
              },
            }
          : {}),
        // Senha definida pelo coordenador (não pelo próprio usuário) → troca obrigatória no 1º acesso.
        mustChangePassword: true,
      },
    });

    this.logger.log(`Usuario criado — id=${user.id}, email="${user.email}", role=${user.role}, circuitId=${circuitId}`);

    void this.auditLogService
      .log('CREATE', 'User', user.id, caller.sub, {
        oldValues: null,
        newValues: user as unknown as Record<string, unknown>,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: user.id }, 'Falha ao gravar audit log'));

    return this.toUserResponse(user, this.canViewPhone(caller, user.id));
  }

  async findByCircuit(
    circuitId: string,
    user: JwtPayload,
    page: number,
    limit: number,
  ): Promise<PaginatedResponse<UserResponse>> {
    // Defense-in-depth: além do CircuitOwnershipGuard (que valida :circuitId no path),
    // o service valida o escopo pelo claim do token — nunca confiando apenas na URL.
    checkCircuitOwnership(user, circuitId);
    await this.ensureCircuitExists(circuitId);

    this.logger.debug(`Listando usuarios — circuitId=${circuitId}, page=${page}, limit=${limit}`);

    const where = { circuitId, isActive: true };

    const [data, total] = await Promise.all([
      this.prisma.client.user.findMany({
        where,
        orderBy: { name: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.client.user.count({ where }),
    ]);

    return {
      data: data.map((u) => this.toUserResponse(u, this.canViewPhone(user, u.id))),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: string, caller: JwtPayload): Promise<UserResponse> {
    const user = await this.prisma.client.user.findUnique({
      where: { id },
    });

    if (!user) {
      this.logger.warn(`Usuario nao encontrado — id=${id}`);
      throw new NotFoundException('Usuario nao encontrado');
    }

    checkCircuitOwnership(caller, user.circuitId);

    return this.toUserResponse(user, this.canViewPhone(caller, user.id));
  }

  async findMe(caller: JwtPayload): Promise<UserResponse> {
    const user = await this.prisma.client.user.findUnique({
      where: { id: caller.sub },
    });

    if (!user) {
      this.logger.warn(`Usuario nao encontrado — id=${caller.sub}`);
      throw new NotFoundException('Usuario nao encontrado');
    }

    return this.toUserResponse(user, true);
  }

  async updateMe(dto: UpdateMyProfileDto, caller: JwtPayload): Promise<UserResponse> {
    const existing = await this.prisma.client.user.findUnique({
      where: { id: caller.sub },
    });

    if (!existing) {
      this.logger.warn(`Usuario nao encontrado — id=${caller.sub}`);
      throw new NotFoundException('Usuario nao encontrado');
    }

    const nameChanged = dto.name !== undefined && dto.name !== existing.name;
    const phoneChanged = dto.phone !== undefined && dto.phone !== existing.phone;

    const data: Prisma.UserUpdateInput = {
      ...(nameChanged && { name: dto.name }),
      ...(phoneChanged && { phone: dto.phone }),
    };

    if (Object.keys(data).length === 0) {
      return this.toUserResponse(existing, true);
    }

    const updated = await this.prisma.client.user.update({
      where: { id: caller.sub },
      data,
    });

    const oldValues: Record<string, unknown> = {
      ...(nameChanged && { name: existing.name }),
      ...(phoneChanged && { phone: existing.phone }),
    };
    const newValues: Record<string, unknown> = {
      ...(nameChanged && { name: updated.name }),
      ...(phoneChanged && { phone: updated.phone }),
    };

    this.logger.log(`Perfil atualizado pelo proprio usuario — id=${caller.sub}`);

    void this.auditLogService
      .log('UPDATE', 'User', caller.sub, caller.sub, { oldValues, newValues })
      .catch((err: unknown) => this.logger.error({ err, entityId: caller.sub }, 'Falha ao gravar audit log'));

    return this.toUserResponse(updated, true);
  }

  async update(id: string, dto: UpdateUserDto, caller: JwtPayload): Promise<UserResponse> {
    const existing = await this.findOneRaw(id, caller);

    const email = dto.email === undefined ? undefined : normalizeEmail(dto.email);

    if (email !== undefined) {
      await this.ensureEmailUnique(email, id);
    }

    if (dto.congregationId !== undefined) {
      await this.ensureCongregationBelongsToCircuit(dto.congregationId, existing.circuitId);
    }

    const passwordHash = dto.password ? await this.hashing.hash(dto.password) : undefined;
    const isPasswordReset = passwordHash !== undefined;
    const congregationChanged = dto.congregationId !== undefined && dto.congregationId !== existing.congregationId;
    const shouldRevokeSessions = isPasswordReset || congregationChanged;

    const updateUser = this.prisma.client.user.update({
      where: { id },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(email !== undefined && { email }),
        ...(dto.phone !== undefined && { phone: dto.phone }),
        ...(passwordHash !== undefined && { passwordHash }),
        ...(dto.role !== undefined && { role: dto.role }),
        ...(dto.congregationId !== undefined && { congregationId: dto.congregationId }),
        // Reset de senha por admin ou troca de congregação invalida sessões ativas
        // (evita tokens com flag ou `congregationIds` desatualizados).
        ...(isPasswordReset && { mustChangePassword: true }),
        ...(shouldRevokeSessions && { sessionVersion: { increment: 1 } }),
      },
    });

    const updated = shouldRevokeSessions
      ? await this.updateWithSideEffects(updateUser, existing, dto, isPasswordReset, congregationChanged)
      : await updateUser;

    this.logger.log(`Usuario atualizado — id=${id}`);

    void this.auditLogService
      .log('UPDATE', 'User', id, caller.sub, {
        oldValues: existing as unknown as Record<string, unknown>,
        newValues: updated as unknown as Record<string, unknown>,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: id }, 'Falha ao gravar audit log'));

    return this.toUserResponse(updated, this.canViewPhone(caller, updated.id));
  }

  /**
   * Grava o usuário e aplica efeitos colaterais na mesma transação: revoga sessões,
   * limpa tentativas de senha (no reset) e sincroniza `user_congregations` quando a
   * congregação primária muda (evitando manter acesso indevido à congregação antiga).
   */
  private async updateWithSideEffects<T>(
    update: Prisma.PrismaPromise<T>,
    existing: User,
    dto: UpdateUserDto,
    isPasswordReset: boolean,
    congregationChanged: boolean,
  ): Promise<T> {
    const operations: Prisma.PrismaPromise<unknown>[] = [
      update,
      this.prisma.client.session.deleteMany({ where: { userId: existing.id } }),
    ];

    if (isPasswordReset) {
      operations.push(this.prisma.client.passwordChangeAttempt.deleteMany({ where: { userId: existing.id } }));
    }

    if (congregationChanged && existing.congregationId) {
      operations.push(
        this.prisma.client.userCongregation.deleteMany({
          where: { userId: existing.id, congregationId: existing.congregationId },
        }),
      );
    }

    if (congregationChanged && dto.congregationId) {
      operations.push(
        this.prisma.client.userCongregation.upsert({
          where: {
            userId_congregationId: {
              userId: existing.id,
              congregationId: dto.congregationId,
            },
          },
          create: {
            userId: existing.id,
            congregationId: dto.congregationId,
            role: dto.role ?? existing.role,
          },
          update: {
            role: dto.role ?? existing.role,
          },
        }),
      );
    }

    const [updated] = await this.prisma.client.$transaction(operations);

    return updated as T;
  }

  async remove(id: string, caller: JwtPayload): Promise<void> {
    const existing = await this.findOne(id, caller);

    const updated = await this.prisma.client.user.update({
      where: { id },
      data: { isActive: false },
    });

    this.logger.log(`Usuario desativado (soft-delete) — id=${id}`);

    void this.auditLogService
      .log('DEACTIVATE', 'User', id, caller.sub, {
        oldValues: existing as unknown as Record<string, unknown>,
        newValues: updated as unknown as Record<string, unknown>,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: id }, 'Falha ao gravar audit log'));
  }

  async findByEmailForAuth(email: string): Promise<{
    id: string;
    name: string;
    email: string;
    phone: string | null;
    passwordHash: string | null;
    role: string;
    isActive: boolean;
    mustChangePassword: boolean;
    sessionVersion: number;
    circuitId: string;
    congregationId: string | null;
    createdAt: Date;
    updatedAt: Date;
  } | null> {
    const user = await this.prisma.client.user.findUnique({
      where: { email: normalizeEmail(email) },
    });

    if (!user) {
      return null;
    }

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      passwordHash: user.passwordHash,
      role: user.role,
      isActive: user.isActive,
      mustChangePassword: user.mustChangePassword,
      sessionVersion: user.sessionVersion,
      circuitId: user.circuitId,
      congregationId: user.congregationId,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }

  async findByEmail(email: string): Promise<UserResponse | null> {
    const user = await this.prisma.client.user.findUnique({
      where: { email: normalizeEmail(email) },
    });

    if (!user) {
      return null;
    }

    // Sem contexto de chamador, omite phone por padrão (fail-closed).
    return this.toUserResponse(user, false);
  }

  // ── Private ────────────────────────────────────────────────────

  private async ensureCircuitExists(circuitId: string): Promise<void> {
    const circuit = await this.prisma.client.circuit.findUnique({
      where: { id: circuitId },
    });

    if (!circuit) {
      this.logger.warn(`Circuito nao encontrado ao validar dependencia — circuitId=${circuitId}`);
      throw new NotFoundException('Circuito nao encontrado');
    }
  }

  private async ensureCongregationBelongsToCircuit(congregationId: string, circuitId: string): Promise<void> {
    const congregation = await this.prisma.client.congregation.findUnique({
      where: { id: congregationId },
    });

    if (!congregation) {
      this.logger.warn(`Congregacao nao encontrada — congregationId=${congregationId}`);
      throw new NotFoundException('Congregacao nao encontrada');
    }

    if (congregation.circuitId !== circuitId) {
      this.logger.warn(
        `Congregacao nao pertence ao circuito — congregationId=${congregationId}, circuitId=${circuitId}`,
      );
      throw new UnprocessableEntityException('Congregacao nao pertence ao circuito informado');
    }
  }

  private async ensureEmailUnique(email: string, excludeId?: string): Promise<void> {
    const existing = await this.prisma.client.user.findUnique({
      where: { email: normalizeEmail(email) },
    });

    if (existing && existing.id !== excludeId) {
      this.logger.warn(`Conflito ao criar/atualizar usuario — email duplicado: ${email}`);
      throw new ConflictException('Ja existe um usuario com este email');
    }
  }

  private async findOneRaw(id: string, caller: JwtPayload): Promise<User> {
    const user = await this.prisma.client.user.findUnique({
      where: { id },
    });

    if (!user) {
      this.logger.warn(`Usuario nao encontrado — id=${id}`);
      throw new NotFoundException('Usuario nao encontrado');
    }

    checkCircuitOwnership(caller, user.circuitId);

    return user;
  }

  /**
   * Celular é dado pessoal: visível apenas ao próprio usuário e a papéis de circuito
   * (`CIRCUIT_COORDINATOR` e `CIRCUIT_ASSISTANT`) para contato operacional (SUC-62).
   */
  private canViewPhone(caller: JwtPayload, targetUserId: string): boolean {
    return caller.sub === targetUserId || isCircuitRole(caller.role);
  }

  private toUserResponse(
    user: {
      id: string;
      name: string;
      email: string;
      phone: string | null;
      role: string;
      isActive: boolean;
      mustChangePassword: boolean;
      circuitId: string;
      congregationId: string | null;
      createdAt: Date;
      updatedAt: Date;
    },
    includePhone: boolean,
  ): UserResponse {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: includePhone ? user.phone : null,
      role: user.role,
      isActive: user.isActive,
      mustChangePassword: user.mustChangePassword,
      circuitId: user.circuitId,
      congregationId: user.congregationId,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }
}
