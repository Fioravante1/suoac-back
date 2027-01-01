import * as crypto from 'crypto';
import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { checkCircuitOwnership, checkCongregationPermission } from '../common/authorization/circuit-ownership.util';
import { EmailSender } from '../common/email/email-sender';
import { normalizeEmail } from '../common/validators/email.transform';
import type { Prisma } from '../generated/prisma/client';
import { UserRole } from '../generated/prisma/enums';
import { buildInvitationEmail } from '../invitations/invitation-email.template';
import { INVITATION } from '../invitations/invitations.constants';
import { PrismaService } from '../prisma/prisma.service';
import type { PromoteAssistantDto } from './dto/promote-assistant.dto';
import type {
  CongregationTeamMembersResponse,
  CongregationTeamResponse,
  PendingAssistantInvitationResponse,
} from './interfaces/congregation-team-response.interface';

/** Os papéis da equipe, na ordem em que ela é listada. */
const TEAM_ROLES = [UserRole.CONGREGATION_COORDINATOR, UserRole.CONGREGATION_ASSISTANT] as const;

interface LoadedCongregation {
  id: string;
  name: string;
  code: string;
  circuitId: string;
}

@Injectable()
export class CongregationTeamService {
  private readonly logger = new Logger(CongregationTeamService.name);
  private readonly frontendUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailSender: EmailSender,
    private readonly auditRecorder: AuditRecorder,
    config: ConfigService,
  ) {
    const frontendUrl = config.get<string>('FRONTEND_URL');
    if (!frontendUrl) {
      throw new Error('FRONTEND_URL environment variable is not set');
    }
    this.frontendUrl = frontendUrl.replace(/\/+$/, '');
  }

  async getTeam(congregationId: string, user: JwtPayload): Promise<CongregationTeamResponse> {
    const congregation = await this.loadOwnCongregation(congregationId, user);
    const now = new Date();

    const [coordinator, assistant, pendingInvitation] = await Promise.all([
      this.prisma.client.user.findUnique({
        where: { id: user.sub },
        select: { id: true, name: true, email: true, phone: true, createdAt: true },
      }),
      this.prisma.client.user.findFirst({
        where: this.activeAssistantWhere(congregation.id),
        select: { id: true, name: true, email: true, phone: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.client.invitation.findFirst({
        where: {
          congregationId: congregation.id,
          role: UserRole.CONGREGATION_ASSISTANT,
          usedAt: null,
          revokedAt: null,
          declinedAt: null,
          expiresAt: { gt: now },
        },
        select: { id: true, name: true, email: true, phone: true, expiresAt: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    this.logger.debug(`Equipe consultada — congregationId=${congregation.id} userId=${user.sub}`);

    return {
      congregation: { id: congregation.id, name: congregation.name, code: congregation.code },
      coordinator,
      assistant,
      pendingInvitation,
    };
  }

  /**
   * Coordenador primeiro, uma vez cada pessoa. Na congregação principal vale o papel do usuário, que
   * é o que a API autoriza e o que a troca de papel altera: o do vínculo pode ter ficado para trás.
   * Nas demais, vale o do vínculo.
   */
  async getMembers(congregationId: string, user: JwtPayload): Promise<CongregationTeamMembersResponse> {
    const congregation = await this.loadOwnCongregation(congregationId, user);
    const isTeamRole = { in: [...TEAM_ROLES] };
    const users = await this.prisma.client.user.findMany({
      where: {
        isActive: true,
        OR: [
          { congregationId: congregation.id, role: isTeamRole },
          { congregations: { some: { congregationId: congregation.id, role: isTeamRole } } },
        ],
      },
      select: {
        id: true,
        name: true,
        role: true,
        congregationId: true,
        congregations: { where: { congregationId: congregation.id }, select: { role: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    const members = users.map(({ id, name, role: mainRole, congregationId: mainId, congregations: [link] }) => {
      const isMainRole = mainId === congregation.id && TEAM_ROLES.some((teamRole) => teamRole === mainRole);

      return { id, name, role: isMainRole || !link ? mainRole : link.role };
    });

    this.logger.debug(`Membros da equipe consultados — congregationId=${congregation.id} userId=${user.sub}`);

    return {
      members: TEAM_ROLES.flatMap((role) =>
        members.filter((member) => member.role === role).map(({ id, name }) => ({ id, name, role })),
      ),
    };
  }

  async promoteAssistant(
    congregationId: string,
    user: JwtPayload,
    dto: PromoteAssistantDto,
  ): Promise<PendingAssistantInvitationResponse> {
    const congregation = await this.loadOwnCongregation(congregationId, user);
    const email = normalizeEmail(dto.email);
    const phone = dto.phone ?? null;
    const token = this.generateToken();
    const tokenHash = this.hashToken(token);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + INVITATION.TOKEN_TTL_MS);

    const created = await this.prisma.client.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('congregation-assistant'), hashtext(${congregation.id}))`;

      const [existingAssistant, existingInvitation, existingEmail] = await Promise.all([
        tx.user.findFirst({
          where: this.activeAssistantWhere(congregation.id),
          select: { id: true },
        }),
        tx.invitation.findFirst({
          where: {
            congregationId: congregation.id,
            role: UserRole.CONGREGATION_ASSISTANT,
            usedAt: null,
            revokedAt: null,
            declinedAt: null,
            expiresAt: { gt: now },
          },
          select: { id: true },
        }),
        tx.user.findUnique({
          where: { email },
          select: { id: true },
        }),
      ]);

      if (existingAssistant) {
        throw new ConflictException('Já existe um assistente ativo nesta congregação');
      }

      if (existingInvitation) {
        throw new ConflictException('Já existe um convite de assistente pendente para esta congregação');
      }

      if (existingEmail) {
        throw new ConflictException('Este e-mail já está cadastrado no sistema');
      }

      // Revoga eventuais convites expirados anteriores para não ficarem órfãos.
      const expired = await tx.invitation.updateManyAndReturn({
        where: {
          congregationId: congregation.id,
          role: UserRole.CONGREGATION_ASSISTANT,
          usedAt: null,
          revokedAt: null,
          declinedAt: null,
          expiresAt: { lte: now },
        },
        data: { revokedAt: now },
        select: { id: true },
      });

      await this.auditRecorder.recordMany(
        tx,
        expired.map(({ id }) => ({
          action: 'UPDATE',
          entity: 'Invitation',
          entityId: id,
          userId: user.sub,
          oldValues: { revokedAt: null },
          newValues: { revokedAt: now, action: 'REPLACE_EXPIRED' },
        })),
      );

      const invitation = await tx.invitation.create({
        data: {
          name: dto.name,
          email,
          phone,
          role: UserRole.CONGREGATION_ASSISTANT,
          tokenHash,
          expiresAt,
          circuitId: congregation.circuitId,
          congregationId: congregation.id,
          createdById: user.sub,
        },
        include: { createdBy: { select: { name: true } } },
      });

      await this.auditRecorder.record(tx, {
        action: 'CREATE',
        entity: 'Invitation',
        entityId: invitation.id,
        userId: user.sub,
        newValues: invitation,
      });

      return invitation;
    });

    await this.deliverAssistantInvitationEmail(
      created.id,
      created.email,
      created.name,
      created.createdBy.name,
      congregation.name,
      token,
    );

    this.logger.log(`Convite de assistente enviado — invitationId=${created.id} congregationId=${congregation.id}`);

    return {
      id: created.id,
      name: created.name,
      email: created.email,
      phone: created.phone,
      expiresAt: created.expiresAt,
      createdAt: created.createdAt,
    };
  }

  async resendAssistantInvitation(
    congregationId: string,
    user: JwtPayload,
  ): Promise<PendingAssistantInvitationResponse> {
    const congregation = await this.loadOwnCongregation(congregationId, user);
    const now = new Date();
    const token = this.generateToken();
    const tokenHash = this.hashToken(token);
    const expiresAt = new Date(now.getTime() + INVITATION.TOKEN_TTL_MS);

    const updated = await this.prisma.client.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('congregation-assistant'), hashtext(${congregation.id}))`;

      const [existingAssistant, invitation] = await Promise.all([
        tx.user.findFirst({
          where: this.activeAssistantWhere(congregation.id),
          select: { id: true },
        }),
        tx.invitation.findFirst({
          where: {
            congregationId: congregation.id,
            role: UserRole.CONGREGATION_ASSISTANT,
            usedAt: null,
            revokedAt: null,
            declinedAt: null,
            expiresAt: { gt: now },
          },
          include: { createdBy: { select: { name: true } } },
          orderBy: { createdAt: 'desc' },
        }),
      ]);

      if (existingAssistant) {
        throw new ConflictException('Já existe um assistente ativo nesta congregação');
      }

      if (!invitation) {
        throw new NotFoundException('Nenhum convite de assistente pendente para reenviar');
      }

      const existingEmail = await tx.user.findUnique({
        where: { email: invitation.email },
        select: { id: true },
      });

      if (existingEmail) {
        throw new ConflictException('Este e-mail já está cadastrado no sistema');
      }

      const result = await tx.invitation.updateMany({
        where: {
          id: invitation.id,
          usedAt: null,
          revokedAt: null,
          declinedAt: null,
        },
        data: { tokenHash, expiresAt, renewalRequestedAt: null },
      });

      if (result.count !== 1) {
        throw new ConflictException('O convite não está mais pendente');
      }

      await this.auditRecorder.record(tx, {
        action: 'UPDATE',
        entity: 'Invitation',
        entityId: invitation.id,
        userId: user.sub,
        oldValues: { expiresAt: invitation.expiresAt },
        newValues: { expiresAt, action: 'RESEND' },
      });

      return {
        id: invitation.id,
        name: invitation.name,
        email: invitation.email,
        phone: invitation.phone,
        expiresAt,
        createdAt: invitation.createdAt,
        inviterName: invitation.createdBy.name,
      };
    });

    await this.deliverAssistantInvitationEmail(
      updated.id,
      updated.email,
      updated.name,
      updated.inviterName,
      congregation.name,
      token,
    );

    this.logger.log(`Convite de assistente reenviado — invitationId=${updated.id} congregationId=${congregation.id}`);

    return {
      id: updated.id,
      name: updated.name,
      email: updated.email,
      phone: updated.phone,
      expiresAt: updated.expiresAt,
      createdAt: updated.createdAt,
    };
  }

  async revokeAssistantInvitation(congregationId: string, user: JwtPayload): Promise<void> {
    const congregation = await this.loadOwnCongregation(congregationId, user);
    const now = new Date();

    const invitationId = await this.prisma.client.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('congregation-assistant'), hashtext(${congregation.id}))`;

      const invitation = await tx.invitation.findFirst({
        where: {
          congregationId: congregation.id,
          role: UserRole.CONGREGATION_ASSISTANT,
          usedAt: null,
          revokedAt: null,
          declinedAt: null,
          expiresAt: { gt: now },
        },
        select: { id: true },
        orderBy: { createdAt: 'desc' },
      });

      if (!invitation) {
        throw new NotFoundException('Nenhum convite de assistente pendente');
      }

      const result = await tx.invitation.updateMany({
        where: {
          id: invitation.id,
          usedAt: null,
          revokedAt: null,
          declinedAt: null,
        },
        data: { revokedAt: now },
      });

      if (result.count !== 1) {
        throw new ConflictException('O convite não está mais pendente');
      }

      await this.auditRecorder.record(tx, {
        action: 'UPDATE',
        entity: 'Invitation',
        entityId: invitation.id,
        userId: user.sub,
        oldValues: { revokedAt: null },
        newValues: { revokedAt: now },
      });

      return invitation.id;
    });

    this.logger.log(`Convite de assistente revogado — invitationId=${invitationId} congregationId=${congregation.id}`);
  }

  async removeAssistant(congregationId: string, user: JwtPayload): Promise<void> {
    const congregation = await this.loadOwnCongregation(congregationId, user);

    const assistantId = await this.prisma.client.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('congregation-assistant'), hashtext(${congregation.id}))`;

      const assistant = await tx.user.findFirst({
        where: this.activeAssistantWhere(congregation.id),
        select: { id: true, congregationId: true },
      });

      if (!assistant) {
        throw new NotFoundException('Nenhum assistente ativo nesta congregação');
      }

      await tx.userCongregation.deleteMany({
        where: { userId: assistant.id, congregationId: congregation.id },
      });

      const remainingLink = await tx.userCongregation.findFirst({
        where: { userId: assistant.id, congregationId: { not: congregation.id } },
        select: { congregationId: true },
      });

      if (remainingLink) {
        await tx.user.update({
          where: { id: assistant.id },
          data: {
            ...(assistant.congregationId === congregation.id && { congregationId: remainingLink.congregationId }),
            sessionVersion: { increment: 1 },
          },
        });

        await tx.session.deleteMany({ where: { userId: assistant.id } });

        await this.auditRecorder.record(tx, {
          action: 'DELETE',
          entity: 'UserCongregation',
          entityId: assistant.id,
          userId: user.sub,
          oldValues: { userId: assistant.id, congregationId: congregation.id, role: UserRole.CONGREGATION_ASSISTANT },
        });

        return assistant.id;
      }

      const result = await tx.user.updateMany({
        where: { id: assistant.id, isActive: true },
        data: {
          isActive: false,
          sessionVersion: { increment: 1 },
        },
      });

      if (result.count !== 1) {
        throw new NotFoundException('Nenhum assistente ativo nesta congregação');
      }

      await tx.session.deleteMany({ where: { userId: assistant.id } });

      await this.auditRecorder.record(tx, {
        action: 'UPDATE',
        entity: 'User',
        entityId: assistant.id,
        userId: user.sub,
        oldValues: { isActive: true, role: UserRole.CONGREGATION_ASSISTANT },
        newValues: { isActive: false },
      });

      return assistant.id;
    });

    this.logger.log(`Acesso de assistente removido — assistantId=${assistantId} congregationId=${congregation.id}`);
  }

  private activeAssistantWhere(congregationId: string): Prisma.UserWhereInput {
    return {
      isActive: true,
      OR: [
        { congregationId, role: UserRole.CONGREGATION_ASSISTANT },
        { congregations: { some: { congregationId, role: UserRole.CONGREGATION_ASSISTANT } } },
      ],
    };
  }

  private async deliverAssistantInvitationEmail(
    invitationId: string,
    email: string,
    name: string,
    inviterName: string,
    congregationName: string,
    token: string,
  ): Promise<void> {
    const link = `${this.frontendUrl}/accept-invitation?token=${token}`;
    try {
      await this.emailSender.send(
        buildInvitationEmail(email, name, inviterName, congregationName, link, UserRole.CONGREGATION_ASSISTANT),
      );
    } catch (err: unknown) {
      this.logger.error({ err, invitationId }, 'Falha ao enviar convite de assistente');
    }
  }

  private async loadOwnCongregation(congregationId: string, user: JwtPayload): Promise<LoadedCongregation> {
    const congregation = await this.prisma.client.congregation.findUnique({
      where: { id: congregationId },
      select: { id: true, name: true, code: true, circuitId: true },
    });

    if (!congregation) {
      throw new NotFoundException('Congregação não encontrada');
    }

    checkCircuitOwnership(user, congregation.circuitId);
    checkCongregationPermission(user, congregation.id, 'equipe da congregação');

    return congregation;
  }

  private generateToken(): string {
    return crypto.randomBytes(INVITATION.TOKEN_BYTES).toString('hex');
  }

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }
}
