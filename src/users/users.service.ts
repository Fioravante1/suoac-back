import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { checkCircuitOwnership, isCircuitRole } from '../common/authorization/circuit-ownership.util';
import { checkCanManageRole, checkCircuitRole } from '../common/authorization/role-policy.util';
import { HashingService } from '../common/hashing/hashing.service';
import { normalizeEmail } from '../common/validators/email.transform';
import type { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import type { Prisma, User } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateUserDto } from './dto/create-user.dto';
import type { UpdateMyProfileDto } from './dto/update-my-profile.dto';
import type { UpdateUserDto } from './dto/update-user.dto';
import type { UserResponse } from './interfaces/user-response.interface';
import { lockUser, lockUsersInOrder } from './user-lock.util';

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly hashing: HashingService,
    private readonly auditLogService: AuditLogService,
  ) {}

  async create(circuitId: string, dto: CreateUserDto, caller: JwtPayload): Promise<UserResponse> {
    checkCircuitRole(caller, 'criar usuários');
    checkCircuitOwnership(caller, circuitId);
    checkCanManageRole(caller, dto.role);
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

    this.logger.log(`Usuario criado — id=${user.id}, role=${user.role}, circuitId=${circuitId}`);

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
    checkCircuitRole(user, 'listar os usuários do circuito');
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
    checkCircuitRole(caller, 'consultar usuários');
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

  /**
   * Conferências e escrita ficam na mesma transação, com a conta travada: sem isso, o papel do alvo
   * poderia mudar entre a conferência da hierarquia e a gravação.
   */
  async update(id: string, dto: UpdateUserDto, caller: JwtPayload): Promise<UserResponse> {
    checkCircuitRole(caller, 'alterar usuários');

    // A própria senha muda em `/auth/change-password`, que exige a atual.
    if (dto.password !== undefined && id === caller.sub) {
      throw new ForbiddenException('Use a troca de senha para alterar a própria senha');
    }

    const email = dto.email === undefined ? undefined : normalizeEmail(dto.email);
    // Hash antes da transação: é lento de propósito, e a conta ficaria travada enquanto ele roda.
    const passwordHash = dto.password ? await this.hashing.hash(dto.password) : undefined;
    const isPasswordReset = passwordHash !== undefined;

    const { existing, updated } = await this.prisma.client.$transaction(async (tx) => {
      if (email !== undefined) {
        await lockUsersInOrder(tx, [id, caller.sub]);
      }

      const current = await this.lockManageableUser(tx, id, caller);
      this.ensureRoleChangeAllowed(current, dto, caller);

      if (email !== undefined) {
        await this.ensureEmailUnique(email, id, tx);
      }

      if (dto.congregationId !== undefined) {
        await this.ensureCongregationBelongsToCircuit(dto.congregationId, current.circuitId, tx);
      }

      const congregationChanged = dto.congregationId !== undefined && dto.congregationId !== current.congregationId;
      const roleChanged = dto.role !== undefined && dto.role !== current.role;
      const shouldRevokeSessions = isPasswordReset || roleChanged || congregationChanged;

      const saved = await tx.user.update({
        where: { id },
        data: {
          ...(dto.name !== undefined && { name: dto.name }),
          ...(email !== undefined && { email }),
          ...(dto.phone !== undefined && { phone: dto.phone }),
          ...(passwordHash !== undefined && { passwordHash }),
          ...(dto.role !== undefined && { role: dto.role }),
          ...(dto.congregationId !== undefined && { congregationId: dto.congregationId }),
          // Reset de senha por admin, papel novo ou troca de congregação invalida sessões ativas
          // (evita tokens com flag, papel ou `congregationIds` desatualizados).
          ...(isPasswordReset && { mustChangePassword: true }),
          ...(shouldRevokeSessions && { sessionVersion: { increment: 1 } }),
        },
      });

      if (shouldRevokeSessions) {
        await tx.session.deleteMany({ where: { userId: id } });
      }

      if (isPasswordReset) {
        await tx.passwordChangeAttempt.deleteMany({ where: { userId: id } });
      }

      await this.syncCongregationLinks(tx, current, dto, congregationChanged);

      return { existing: current, updated: saved };
    });

    this.logger.log(`Usuario atualizado — id=${id}`);

    void this.auditLogService
      .log('UPDATE', 'User', id, caller.sub, {
        oldValues: existing as unknown as Record<string, unknown>,
        newValues: updated as unknown as Record<string, unknown>,
      })
      .catch((err: unknown) => this.logger.error({ err, entityId: id }, 'Falha ao gravar audit log'));

    return this.toUserResponse(updated, this.canViewPhone(caller, updated.id));
  }

  async remove(id: string, caller: JwtPayload): Promise<void> {
    checkCircuitRole(caller, 'desativar usuários');

    if (id === caller.sub) {
      throw new ForbiddenException('Ninguém pode desativar a própria conta');
    }

    const { existing, updated } = await this.prisma.client.$transaction(async (tx) => {
      const current = await this.lockManageableUser(tx, id, caller);
      const saved = await tx.user.update({
        where: { id },
        data: { isActive: false, sessionVersion: { increment: 1 } },
      });
      await tx.session.deleteMany({ where: { userId: id } });

      return { existing: current, updated: saved };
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

  private async ensureCongregationBelongsToCircuit(
    congregationId: string,
    circuitId: string,
    db: Prisma.TransactionClient = this.prisma.client,
  ): Promise<void> {
    const congregation = await db.congregation.findUnique({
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

  private async ensureEmailUnique(
    email: string,
    excludeId?: string,
    db: Prisma.TransactionClient = this.prisma.client,
  ): Promise<void> {
    const existing = await db.user.findUnique({
      where: { email: normalizeEmail(email) },
    });

    if (existing && existing.id !== excludeId) {
      this.logger.warn(`Conflito ao criar/atualizar usuario — email duplicado — userId=${existing.id}`);
      throw new ConflictException('Ja existe um usuario com este email');
    }
  }

  /** Trava a conta, relê e confere circuito e hierarquia. Lança `404` ou `403` antes de qualquer escrita. */
  private async lockManageableUser(tx: Prisma.TransactionClient, id: string, caller: JwtPayload): Promise<User> {
    await lockUser(tx, id);
    const user = await tx.user.findUnique({ where: { id } });

    if (!user) {
      this.logger.warn(`Usuario nao encontrado — id=${id}`);
      throw new NotFoundException('Usuario nao encontrado');
    }

    checkCircuitOwnership(caller, user.circuitId);
    checkCanManageRole(caller, user.role);

    return user;
  }

  private ensureRoleChangeAllowed(existing: User, dto: UpdateUserDto, caller: JwtPayload): void {
    if (dto.role === undefined || dto.role === existing.role) {
      return;
    }

    if (existing.id === caller.sub) {
      throw new ForbiddenException('Ninguém pode alterar o próprio papel');
    }

    checkCanManageRole(caller, dto.role);

    // Papel de congregação sem congregação não acessa nada: a conta de circuito pode não ter uma.
    if (!isCircuitRole(dto.role) && !(dto.congregationId ?? existing.congregationId)) {
      throw new UnprocessableEntityException('Informe a congregação para atribuir um papel de congregação');
    }
  }

  /**
   * Mantém `user_congregations` coerente com a conta: troca o vínculo da congregação principal, para
   * não sobrar acesso à antiga, e leva o papel novo a todos os vínculos. O papel é um só por conta,
   * tanto no cadastro quanto no aceite de convite.
   */
  private async syncCongregationLinks(
    tx: Prisma.TransactionClient,
    existing: User,
    dto: UpdateUserDto,
    congregationChanged: boolean,
  ): Promise<void> {
    const userId = existing.id;
    const role = dto.role ?? existing.role;

    if (congregationChanged && existing.congregationId) {
      await tx.userCongregation.deleteMany({ where: { userId, congregationId: existing.congregationId } });
    }

    if (congregationChanged && dto.congregationId) {
      await tx.userCongregation.upsert({
        where: { userId_congregationId: { userId, congregationId: dto.congregationId } },
        create: { userId, congregationId: dto.congregationId, role },
        update: { role },
      });
    }

    if (dto.role !== undefined) {
      await tx.userCongregation.updateMany({ where: { userId }, data: { role } });
    }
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
