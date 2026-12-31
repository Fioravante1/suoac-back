import * as crypto from 'crypto';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuditSnapshot } from '../audit-log/audit-fields';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import { AuthService } from '../auth/auth.service';
import type { AuthResponse } from '../auth/interfaces/auth-response.interface';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { LoginThrottleService } from '../auth/login-throttle.service';
import { checkCircuitOwnership, isCircuitRole } from '../common/authorization/circuit-ownership.util';
import { EmailSender } from '../common/email/email-sender';
import type { EmailMessage } from '../common/email/interfaces/email-message.interface';
import { HashingService } from '../common/hashing/hashing.service';
import { normalizeEmail } from '../common/validators/email.transform';
import { onlyDigits } from '../common/validators/phone.constants';
import { Prisma } from '../generated/prisma/client';
import { UserRole, type InvitationDeclineReason } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import type { AcceptInvitationDto } from './dto/accept-invitation.dto';
import type { DeclineInvitationDto } from './dto/decline-invitation.dto';
import {
  buildInvitationAcceptedEmail,
  buildInvitationDeclinedEmail,
  buildInvitationEmail,
  buildInvitationRenewalRequestEmail,
} from './invitation-email.template';
import {
  exceptionForState,
  invitationEmailAlreadyRegistered,
  invitationExistingAccountPasswordInvalid,
  invitationExpired,
  invitationNotExpired,
  invitationNotFound,
} from './invitation-errors';
import { INVITABLE_ROLES, INVITATION } from './invitations.constants';
import type { CreateInvitationInput } from './interfaces/create-invitation-input.interface';
import type { InvitationContextResponse } from './interfaces/invitation-context-response.interface';
import type { InvitationResponse, IssuedInvitationResponse } from './interfaces/invitation-response.interface';
import type { InvitationState } from './interfaces/invitation-state.type';

interface InvitationRow {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: string;
  tokenHash: string;
  congregationId: string;
  circuitId: string;
  createdById: string;
  expiresAt: Date;
  usedAt: Date | null;
  revokedAt: Date | null;
  declinedAt: Date | null;
  renewalRequestedAt: Date | null;
  createdAt: Date;
}

interface InvitationWithContext extends InvitationRow {
  circuit: { name: string; city: string; state: string };
  congregation: { name: string; code: string };
  createdBy: { name: string };
}

interface InvitationAudit {
  userId: string;
  oldValues: AuditSnapshot<'Invitation'>;
  newValues: AuditSnapshot<'Invitation'>;
}

/** Nomes que o convite carrega para a tela de aceite e para o e-mail. */
const CONTEXT_INCLUDE = {
  circuit: { select: { name: true, city: true, state: true } },
  congregation: { select: { name: true, code: true } },
  createdBy: { select: { name: true } },
} as const;

@Injectable()
export class InvitationsService {
  private readonly logger = new Logger(InvitationsService.name);
  private readonly frontendUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly hashingService: HashingService,
    private readonly emailSender: EmailSender,
    private readonly auditRecorder: AuditRecorder,
    private readonly authService: AuthService,
    private readonly loginThrottle: LoginThrottleService,
    config: ConfigService,
  ) {
    const frontendUrl = config.get<string>('FRONTEND_URL');

    if (!frontendUrl) {
      throw new Error('FRONTEND_URL environment variable is not set');
    }

    this.frontendUrl = frontendUrl.replace(/\/+$/, '');
  }

  /**
   * Contexto que a tela de aceite mostra antes de pedir dados. Público: quem
   * tem o token é, por construção, o convidado, mas a resposta continua sendo o
   * mínimo necessário.
   */
  async findByToken(token: string): Promise<InvitationContextResponse> {
    const invitation = await this.loadByToken(token);

    this.assertPending(invitation);

    return {
      name: invitation.name,
      email: invitation.email,
      phone: invitation.phone,
      role: invitation.role,
      invitedBy: invitation.createdBy.name,
      circuit: invitation.circuit.name,
      circuitCity: invitation.circuit.city,
      circuitState: invitation.circuit.state,
      congregation: invitation.congregation.name,
      congregationCode: invitation.congregation.code,
      expiresAt: invitation.expiresAt,
    };
  }

  /**
   * Cria o usuário com a senha definida, ligado à congregação e ao papel do
   * convite, consome o token e devolve a sessão.
   *
   * Nome e celular vêm do próprio convidado, que os confirmou na tela; e-mail,
   * papel e congregação são os do convite.
   *
   * O usuário nasce com `mustChangePassword: false`: ele acabou de escolher a
   * senha, e mandá-lo ao fluxo de primeiro acesso o faria trocá-la logo em
   * seguida.
   */
  async accept(token: string, dto: AcceptInvitationDto): Promise<AuthResponse> {
    const invitation = await this.loadByToken(token);

    this.assertPending(invitation);
    const existingUser = await this.findExistingUserForInvitation(invitation.email);

    if (existingUser) {
      return this.acceptForExistingUser(invitation, existingUser, dto);
    }

    const passwordHash = await this.hashingService.hash(dto.password);
    const user = await this.consume(invitation, dto, passwordHash);
    const session = await this.authService.issueSession(user);

    this.logger.log(`Convite aceito — invitationId=${invitation.id} userId=${user.id}`);

    void this.notifyInviter(invitation, 'aceite', (to) =>
      buildInvitationAcceptedEmail({
        to,
        inviterName: invitation.createdBy.name,
        userName: user.name,
        userEmail: invitation.email,
        congregation: invitation.congregation.name,
      }),
    );

    return session;
  }

  /**
   * Recusa feita pelo próprio convidado. O convite deixa de poder ser aceito, e
   * quem o enviou recebe um e-mail com o motivo para convidar outra pessoa.
   * O reenvio pelo circuito reabre o convite.
   */
  async decline(token: string, dto: DeclineInvitationDto): Promise<void> {
    const invitation = await this.loadByToken(token);

    this.assertPending(invitation);
    await this.claimDecline(invitation, dto.reason);

    this.logger.log(`Convite recusado — invitationId=${invitation.id} reason=${dto.reason}`);

    void this.notifyInviter(invitation, 'recusa', (to) =>
      buildInvitationDeclinedEmail({
        to,
        inviterName: invitation.createdBy.name,
        inviteeName: invitation.name,
        inviteeEmail: invitation.email,
        congregation: invitation.congregation.name,
        reason: dto.reason,
      }),
    );
  }

  /**
   * Pedido do convidado que abriu o link depois de expirado: avisa quem enviou
   * o convite, que decide se reenvia. Não gera token nem reabre nada.
   *
   * Um pedido por convite a cada janela: dentro dela responde igual, sem novo
   * e-mail, e a tela mostra "Pedido enviado" do mesmo jeito. A rota é pública e
   * cada pedido vira e-mail para o coordenador.
   */
  async requestRenewal(token: string): Promise<void> {
    const invitation = await this.loadByToken(token);

    this.assertRenewable(invitation);
    // A pessoa pode já ter vínculo nesta congregação ou conta em outro circuito: o aviso
    // pediria ao coordenador um reenvio que o `resend` recusa.
    await this.assertCanBeInvited(invitation.email, invitation.circuitId, invitation.congregationId, invitation.role);

    const claimedAt = await this.claimRenewalRequest(invitation);

    if (!claimedAt) {
      return;
    }

    this.logger.log(`Pedido de novo convite — invitationId=${invitation.id}`);

    void this.notifyRenewalRequest(invitation, claimedAt);
  }

  /**
   * Cria o convite e envia o link por e-mail. Ainda não exposto por endpoint:
   * entra na Fatia 6, quando o cadastro de congregação passa a convidar.
   */
  async create(input: CreateInvitationInput, user: JwtPayload): Promise<IssuedInvitationResponse> {
    this.assertCanInvite(user);

    // `InvitableRole` só vale em compilação; quem chamar sem passar pelo tipo
    // (um controller futuro sem validação) não pode conceder papel de circuito.
    if (!INVITABLE_ROLES.includes(input.role)) {
      throw new UnprocessableEntityException('Este papel não pode ser concedido por convite');
    }

    const congregation = await this.prisma.client.congregation.findUnique({
      where: { id: input.congregationId },
      select: { id: true, name: true, circuitId: true },
    });

    if (!congregation) {
      throw new NotFoundException('Congregação não encontrada');
    }

    checkCircuitOwnership(user, congregation.circuitId);

    const email = normalizeEmail(input.email);

    // Falha cedo: recusa se o e-mail já pertence a outro circuito ou à mesma congregação.
    await this.assertCanBeInvited(email, congregation.circuitId, congregation.id, input.role);

    const token = this.generateToken();
    const invitation = await this.prisma.client.$transaction(async (tx) => {
      const created = await tx.invitation.create({
        data: {
          name: input.name,
          email,
          phone: this.normalizePhone(input.phone),
          role: input.role,
          tokenHash: this.hashToken(token),
          expiresAt: this.newExpiration(),
          circuitId: congregation.circuitId,
          congregationId: congregation.id,
          createdById: user.sub,
        },
        include: { createdBy: { select: { name: true } } },
      });

      await this.auditRecorder.record(tx, {
        action: 'CREATE',
        entity: 'Invitation',
        entityId: created.id,
        userId: user.sub,
        newValues: created,
      });

      return created;
    });

    this.logger.log(`Convite criado — invitationId=${invitation.id} congregationId=${congregation.id}`);

    return this.deliver(invitation, token, invitation.createdBy.name, congregation.name);
  }

  /**
   * Gera um token novo e renova o prazo. Serve a convite pendente, expirado ou
   * recusado (que volta a pendente); o link antigo deixa de valer, porque só o
   * hash do novo fica no banco.
   */
  async resend(id: string, user: JwtPayload): Promise<IssuedInvitationResponse> {
    const invitation = await this.loadOwned(id, user);
    const state = this.resolveState(invitation);

    if (state === 'USED' || state === 'REVOKED') {
      throw exceptionForState(state);
    }

    // Recusa reenvio se a pessoa já pertence a outro circuito ou à mesma congregação.
    await this.assertCanBeInvited(invitation.email, invitation.circuitId, invitation.congregationId, invitation.role);

    const token = this.generateToken();
    const expiresAt = this.newExpiration();
    const updated = await this.updateWhilePending(
      id,
      {
        tokenHash: this.hashToken(token),
        expiresAt,
        declinedAt: null,
        declineReason: null,
        renewalRequestedAt: null,
      },
      {
        userId: user.sub,
        oldValues: { expiresAt: invitation.expiresAt, declinedAt: invitation.declinedAt },
        newValues: { expiresAt, declinedAt: null, action: 'RESEND' },
      },
    );

    this.logger.log(`Convite reenviado — invitationId=${id}`);

    return this.deliver(updated, token, invitation.createdBy.name, invitation.congregation.name);
  }

  /**
   * Cancela o convite. Repetir a chamada num convite já revogado, ou revogar um
   * já recusado, não muda nada: o recusado segue reenviável pelo circuito.
   */
  async revoke(id: string, user: JwtPayload): Promise<InvitationResponse> {
    const invitation = await this.loadOwned(id, user);
    const state = this.resolveState(invitation);

    if (state === 'USED') {
      throw exceptionForState(state);
    }

    if (state === 'REVOKED' || state === 'DECLINED') {
      return this.toResponse(invitation);
    }

    const revokedAt = new Date();
    const revoked = await this.updateWhilePending(
      id,
      { revokedAt },
      { userId: user.sub, oldValues: { revokedAt: null }, newValues: { revokedAt } },
    );

    this.logger.log(`Convite revogado — invitationId=${id}`);

    return this.toResponse(revoked);
  }

  /**
   * Marca o convite como usado e cria o usuário na mesma transação, então duplo
   * clique não cria duas contas: a segunda chamada não encontra mais convite
   * pendente para consumir.
   */
  private async consume(
    invitation: InvitationWithContext,
    profile: Pick<AcceptInvitationDto, 'name' | 'phone' | 'termsVersion'>,
    passwordHash: string,
  ): Promise<SessionUserRow> {
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        if (invitation.role === UserRole.CONGREGATION_ASSISTANT) {
          await this.assertNoActiveAssistant(tx, invitation.congregationId);
        }

        const claimed = await tx.invitation.updateMany({
          where: {
            id: invitation.id,
            tokenHash: invitation.tokenHash,
            usedAt: null,
            revokedAt: null,
            declinedAt: null,
            expiresAt: { gt: new Date() },
          },
          data: { usedAt: new Date() },
        });

        // Perdeu a corrida: o convite foi aceito, revogado ou expirou entre a
        // leitura e este ponto. Relê para responder com o estado verdadeiro.
        if (claimed.count !== 1) {
          const current = await tx.invitation.findUniqueOrThrow({
            where: { id: invitation.id },
            include: CONTEXT_INCLUDE,
          });
          this.assertPending(current);
          throw new ConflictException('Não foi possível aceitar o convite. Tente novamente.');
        }

        const createdUser = await tx.user.create({
          data: {
            name: profile.name,
            email: invitation.email,
            phone: profile.phone,
            passwordHash,
            role: invitation.role as SessionUserRow['role'],
            circuitId: invitation.circuitId,
            congregationId: invitation.congregationId,
            mustChangePassword: false,
            termsAcceptedAt: profile.termsVersion === undefined ? undefined : new Date(),
            termsVersion: profile.termsVersion,
          },
        });

        await tx.userCongregation.create({
          data: {
            userId: createdUser.id,
            congregationId: invitation.congregationId,
            role: invitation.role as SessionUserRow['role'],
          },
        });

        await this.auditRecorder.record(tx, {
          action: 'CREATE',
          entity: 'User',
          entityId: createdUser.id,
          userId: createdUser.id,
          newValues: {
            invitationId: invitation.id,
            role: createdUser.role,
            congregationId: createdUser.congregationId,
          },
        });

        return createdUser;
      });
    } catch (err: unknown) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        // Alguém criou a conta com este e-mail depois da checagem acima.
        throw invitationEmailAlreadyRegistered();
      }

      throw err;
    }
  }

  /**
   * Marca a recusa só se o convite ainda está pendente e o token é o lido. Se o
   * aceite, a revogação ou outra recusa chegaram entre a leitura e este ponto,
   * relê e responde com o estado verdadeiro, então há um único vencedor. O
   * token no filtro impede que um link já trocado por um reenvio recuse o
   * convite novo. Quem recusa ainda não tem conta: o registro sai sem `userId`, com o convidado como ator.
   */
  private async claimDecline(invitation: InvitationWithContext, reason: InvitationDeclineReason): Promise<void> {
    const declinedAt = new Date();
    const wasDeclined = await this.prisma.client.$transaction(async (tx) => {
      const { count } = await tx.invitation.updateMany({
        where: {
          id: invitation.id,
          tokenHash: invitation.tokenHash,
          usedAt: null,
          revokedAt: null,
          declinedAt: null,
          expiresAt: { gt: declinedAt },
        },
        data: { declinedAt, declineReason: reason },
      });

      if (count !== 1) {
        return false;
      }

      await this.auditRecorder.record(tx, {
        action: 'UPDATE',
        entity: 'Invitation',
        entityId: invitation.id,
        userId: null,
        oldValues: { declinedAt: null },
        newValues: { declinedAt },
        actor: { type: 'INVITEE' },
      });

      return true;
    });

    if (wasDeclined) {
      return;
    }

    const current = await this.findWithContext({ id: invitation.id });

    if (!current) {
      throw invitationNotFound();
    }

    this.assertPending(current);
    throw new ConflictException('Não foi possível recusar o convite. Tente novamente.');
  }

  /**
   * Grava o pedido só se o convite segue expirado e fora da janela do último
   * pedido, e devolve o instante gravado. `null` quer dizer que o aviso já foi
   * dado nesta janela. Se o estado mudou entre a leitura e este ponto, relê e
   * responde com o verdadeiro.
   */
  private async claimRenewalRequest(invitation: InvitationWithContext): Promise<Date | null> {
    const now = Date.now();
    const claimedAt = new Date(now);
    const claimed = await this.prisma.client.invitation.updateMany({
      where: {
        id: invitation.id,
        tokenHash: invitation.tokenHash,
        usedAt: null,
        revokedAt: null,
        declinedAt: null,
        expiresAt: { lte: new Date(now) },
        OR: [
          { renewalRequestedAt: null },
          { renewalRequestedAt: { lte: new Date(now - INVITATION.RENEWAL_REQUEST_WINDOW_MS) } },
        ],
      },
      data: { renewalRequestedAt: claimedAt },
    });

    if (claimed.count === 1) {
      return claimedAt;
    }

    const current = await this.findWithContext({ id: invitation.id });

    if (!current) {
      throw invitationNotFound();
    }

    this.assertRenewable(current);

    return null;
  }

  /**
   * Avisa o coordenador do pedido e, se o aviso não saiu, desfaz o pedido: com
   * ele gravado, as tentativas seguintes da janela responderiam como enviadas e
   * ninguém seria avisado. Desfaz só o instante que este pedido gravou, para não
   * apagar um pedido posterior.
   */
  private async notifyRenewalRequest(invitation: InvitationWithContext, claimedAt: Date): Promise<void> {
    const wasSent = await this.notifyInviter(invitation, 'pedido de novo convite', (to) =>
      buildInvitationRenewalRequestEmail({
        to,
        inviterName: invitation.createdBy.name,
        inviteeName: invitation.name,
        inviteeEmail: invitation.email,
        congregation: invitation.congregation.name,
      }),
    );

    if (wasSent) {
      return;
    }

    try {
      await this.prisma.client.invitation.updateMany({
        where: { id: invitation.id, renewalRequestedAt: claimedAt },
        data: { renewalRequestedAt: null },
      });
    } catch (err: unknown) {
      this.logger.error({ err, invitationId: invitation.id }, 'Falha ao desfazer o pedido de novo convite');
    }
  }

  private async loadByToken(token: string): Promise<InvitationWithContext> {
    const invitation = await this.findWithContext({ tokenHash: this.hashToken(token) });

    if (!invitation) {
      throw invitationNotFound();
    }

    return invitation;
  }

  /** Carrega por id e só entrega ao coordenador do circuito dono do convite. */
  private async loadOwned(id: string, user: JwtPayload): Promise<InvitationWithContext> {
    this.assertCanInvite(user);

    const invitation = await this.findWithContext({ id });

    if (!invitation) {
      throw invitationNotFound();
    }

    checkCircuitOwnership(user, invitation.circuitId);

    return invitation;
  }

  private findWithContext(where: Prisma.InvitationWhereUniqueInput): Promise<InvitationWithContext | null> {
    return this.prisma.client.invitation.findUnique({ where, include: CONTEXT_INCLUDE });
  }

  /**
   * Escreve só se o convite ainda não foi usado nem revogado. O estado lido
   * antes pode ter mudado — um aceite concorrente, por exemplo —, e uma escrita
   * incondicional reviveria ou revogaria um convite já consumido. Quando perde
   * a corrida, responde com o estado verdadeiro.
   */
  private async updateWhilePending(
    id: string,
    data: Prisma.InvitationUpdateInput,
    audit: InvitationAudit,
  ): Promise<InvitationRow> {
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const updated = await tx.invitation.update({ where: { id, usedAt: null, revokedAt: null }, data });
        await this.auditRecorder.record(tx, { action: 'UPDATE', entity: 'Invitation', entityId: id, ...audit });

        return updated;
      });
    } catch (err: unknown) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025')) {
        throw err;
      }

      return this.failLostRace(id);
    }
  }

  private async failLostRace(id: string): Promise<never> {
    const current = await this.findWithContext({ id });

    if (!current) {
      throw invitationNotFound();
    }

    const state = this.resolveState(current);

    if (state === 'USED' || state === 'REVOKED') {
      throw exceptionForState(state);
    }

    throw new ConflictException('Não foi possível concluir a operação. Tente novamente.');
  }

  /** Convidar é atribuição do circuito; coordenador de congregação não convida. */
  private assertCanInvite(user: JwtPayload): void {
    if (isCircuitRole(user.role)) {
      return;
    }

    throw new ForbiddenException('Apenas o circuito pode convidar coordenadores de congregação');
  }

  private assertPending(invitation: InvitationWithContext): void {
    const state = this.resolveState(invitation);

    if (state === 'PENDING') {
      return;
    }

    this.logger.warn(`Convite não aceitável — invitationId=${invitation.id} state=${state}`);

    if (state === 'EXPIRED') {
      throw invitationExpired({
        email: invitation.email,
        invitedBy: invitation.createdBy.name,
        sentAt: invitation.createdAt,
        expiresAt: invitation.expiresAt,
      });
    }

    throw exceptionForState(state);
  }

  /** Só o convite expirado aceita pedido de novo convite; os demais respondem com o próprio estado. */
  private assertRenewable(invitation: InvitationWithContext): void {
    const state = this.resolveState(invitation);

    if (state === 'EXPIRED') {
      return;
    }

    if (state === 'PENDING') {
      throw invitationNotExpired();
    }

    throw exceptionForState(state);
  }

  /**
   * Usado vence revogado, que vence recusado, que vence expirado: é a ordem do
   * que aconteceu de mais definitivo.
   */
  private resolveState(invitation: InvitationRow): InvitationState {
    if (invitation.usedAt) {
      return 'USED';
    }

    if (invitation.revokedAt) {
      return 'REVOKED';
    }

    if (invitation.declinedAt) {
      return 'DECLINED';
    }

    if (invitation.expiresAt.getTime() <= Date.now()) {
      return 'EXPIRED';
    }

    return 'PENDING';
  }

  private async findExistingUserForInvitation(email: string): Promise<
    | (SessionUserRow & {
        passwordHash: string | null;
        congregations?: Array<{ congregationId: string }>;
      })
    | null
  > {
    return this.prisma.client.user.findUnique({
      where: { email: normalizeEmail(email) },
      include: { congregations: { select: { congregationId: true } } },
    });
  }

  private isAlreadyLinkedToCongregation(
    user: { congregationId: string | null; congregations?: Array<{ congregationId: string }> },
    congregationId: string,
  ): boolean {
    if (user.congregationId === congregationId) {
      return true;
    }
    return (user.congregations ?? []).some((link) => link.congregationId === congregationId);
  }

  private async assertNoActiveAssistant(tx: Prisma.TransactionClient, congregationId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('congregation-assistant'), hashtext(${congregationId}))`;

    const existingAssistant = await tx.user.findFirst({
      where: {
        isActive: true,
        OR: [
          { congregationId, role: UserRole.CONGREGATION_ASSISTANT },
          { congregations: { some: { congregationId, role: UserRole.CONGREGATION_ASSISTANT } } },
        ],
      },
      select: { id: true },
    });

    if (existingAssistant) {
      throw new ConflictException('Já existe um assistente ativo nesta congregação');
    }
  }

  private async linkExistingUserInTransaction(
    invitation: InvitationWithContext,
    existingUser: SessionUserRow,
  ): Promise<void> {
    try {
      await this.prisma.client.$transaction(async (tx) => {
        if (invitation.role === UserRole.CONGREGATION_ASSISTANT) {
          await this.assertNoActiveAssistant(tx, invitation.congregationId);
        }

        const claimed = await tx.invitation.updateMany({
          where: {
            id: invitation.id,
            tokenHash: invitation.tokenHash,
            usedAt: null,
            revokedAt: null,
            declinedAt: null,
            expiresAt: { gt: new Date() },
          },
          data: { usedAt: new Date() },
        });

        if (claimed.count !== 1) {
          const current = await tx.invitation.findUniqueOrThrow({
            where: { id: invitation.id },
            include: CONTEXT_INCLUDE,
          });
          this.assertPending(current);
          throw new ConflictException('Não foi possível aceitar o convite. Tente novamente.');
        }

        // Garante que a congregação anterior do usuário também esteja em `user_congregations`.
        if (existingUser.congregationId) {
          await tx.userCongregation.upsert({
            where: {
              userId_congregationId: {
                userId: existingUser.id,
                congregationId: existingUser.congregationId,
              },
            },
            create: {
              userId: existingUser.id,
              congregationId: existingUser.congregationId,
              role: existingUser.role,
            },
            update: {},
          });
        }

        const createdLink = await tx.userCongregation.create({
          data: {
            userId: existingUser.id,
            congregationId: invitation.congregationId,
            role: invitation.role as SessionUserRow['role'],
          },
        });

        await this.auditRecorder.record(tx, {
          action: 'CREATE',
          entity: 'UserCongregation',
          entityId: createdLink.id,
          userId: existingUser.id,
          newValues: {
            invitationId: invitation.id,
            userId: existingUser.id,
            congregationId: invitation.congregationId,
            role: invitation.role,
          },
        });
      });
    } catch (err: unknown) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw invitationEmailAlreadyRegistered();
      }

      throw err;
    }
  }

  private async acceptForExistingUser(
    invitation: InvitationWithContext,
    existingUser: SessionUserRow & {
      passwordHash: string | null;
      congregations?: Array<{ congregationId: string }>;
    },
    dto: AcceptInvitationDto,
  ): Promise<AuthResponse> {
    // Isolamento multi-tenant e integridade de papel: vínculo por convite só é permitido
    // dentro do mesmo circuito, para conta ativa de papel de congregação idêntico ao convite
    // que ainda não esteja vinculada à congregação de destino.
    const sameCircuit = existingUser.circuitId === invitation.circuitId;
    const compatibleRole = !isCircuitRole(existingUser.role) && existingUser.role === invitation.role;
    const alreadyLinked = this.isAlreadyLinkedToCongregation(existingUser, invitation.congregationId);
    if (!sameCircuit || !existingUser.isActive || !compatibleRole || alreadyLinked) {
      this.logger.warn(
        `Convite recusado para conta existente — userId=${existingUser.id} sameCircuit=${sameCircuit} compatibleRole=${compatibleRole} alreadyLinked=${alreadyLinked}`,
      );
      throw invitationEmailAlreadyRegistered();
    }

    // Impede account takeover em endpoint público: quem aceita o convite precisa comprovar
    // que é dono da conta existente informando a senha atual. A contagem é a mesma do login:
    // senão, esta rota daria novas tentativas contra a mesma senha.
    await this.loginThrottle.registerAttempt(invitation.email);

    const passwordMatches =
      existingUser.passwordHash !== null && (await this.hashingService.verify(existingUser.passwordHash, dto.password));
    if (!passwordMatches) {
      this.logger.warn(
        `Senha inválida ao vincular conta existente por convite — invitationId=${invitation.id} userId=${existingUser.id}`,
      );
      throw invitationExistingAccountPasswordInvalid();
    }

    await this.loginThrottle.clear(invitation.email);

    await this.linkExistingUserInTransaction(invitation, existingUser);

    const session = await this.authService.issueSession(existingUser);

    this.logger.log(
      `Usuário existente vinculado a nova congregação — invitationId=${invitation.id} userId=${existingUser.id} congregationId=${invitation.congregationId}`,
    );

    void this.notifyInviter(invitation, 'aceite', (to) =>
      buildInvitationAcceptedEmail({
        to,
        inviterName: invitation.createdBy.name,
        userName: existingUser.name,
        userEmail: invitation.email,
        congregation: invitation.congregation.name,
      }),
    );

    return session;
  }

  private async assertCanBeInvited(
    email: string,
    circuitId: string,
    congregationId: string,
    role: string,
  ): Promise<void> {
    // Busca por igualdade, no índice: o banco só guarda e-mail em minúsculas.
    const existing = await this.prisma.client.user.findUnique({
      where: { email: normalizeEmail(email) },
      select: {
        id: true,
        circuitId: true,
        role: true,
        isActive: true,
        congregationId: true,
        congregations: { select: { congregationId: true } },
      },
    });

    if (!existing) {
      return;
    }

    const canLink =
      existing.circuitId === circuitId &&
      existing.isActive === true &&
      !isCircuitRole(existing.role) &&
      existing.role === role &&
      !this.isAlreadyLinkedToCongregation(existing, congregationId);

    if (canLink) {
      return;
    }

    this.logger.warn(`Convite para e-mail com conta existente — userId=${existing.id}`);
    throw invitationEmailAlreadyRegistered();
  }

  /** Monta a resposta com o link e dispara o e-mail fora do request. */
  private deliver(
    invitation: InvitationRow,
    token: string,
    inviterName: string,
    congregationName: string,
  ): IssuedInvitationResponse {
    const link = `${this.frontendUrl}/accept-invitation?token=${token}`;

    void this.sendEmail(invitation, inviterName, congregationName, link);

    return { ...this.toResponse(invitation), link };
  }

  private async sendEmail(
    invitation: InvitationRow,
    inviterName: string,
    congregationName: string,
    link: string,
  ): Promise<void> {
    try {
      await this.emailSender.send(
        buildInvitationEmail(
          invitation.email,
          invitation.name,
          inviterName,
          congregationName,
          link,
          invitation.role as UserRole,
        ),
      );
      this.logger.log(`E-mail de convite enviado — invitationId=${invitation.id}`);
    } catch (err: unknown) {
      // O link também volta na resposta, então o coordenador ainda pode
      // repassá-lo por outro canal; a falha fica só no log.
      this.logger.error({ err, invitationId: invitation.id }, 'Falha ao enviar e-mail de convite');
    }
  }

  /**
   * Avisa por e-mail quem enviou o convite. Roda fora do request e nunca falha
   * a operação: o aceite, a recusa ou o pedido já foram gravados e valem mesmo
   * sem o aviso, que na falha fica só no log. Devolve se o aviso saiu.
   */
  private async notifyInviter(
    invitation: InvitationWithContext,
    purpose: string,
    buildMessage: (to: string) => EmailMessage,
  ): Promise<boolean> {
    try {
      const inviter = await this.prisma.client.user.findUnique({
        where: { id: invitation.createdById },
        select: { email: true },
      });

      if (!inviter) {
        this.logger.warn(`Aviso de ${purpose} sem destinatário — invitationId=${invitation.id}`);
        return false;
      }

      await this.emailSender.send(buildMessage(inviter.email));
      this.logger.log(`Aviso de ${purpose} enviado — invitationId=${invitation.id}`);

      return true;
    } catch (err: unknown) {
      this.logger.error({ err, invitationId: invitation.id }, `Falha ao enviar aviso de ${purpose} de convite`);

      return false;
    }
  }

  private toResponse(invitation: InvitationRow): InvitationResponse {
    return {
      id: invitation.id,
      name: invitation.name,
      email: invitation.email,
      phone: invitation.phone,
      role: invitation.role,
      congregationId: invitation.congregationId,
      state: this.resolveState(invitation),
      expiresAt: invitation.expiresAt,
      createdAt: invitation.createdAt,
    };
  }

  private newExpiration(): Date {
    return new Date(Date.now() + INVITATION.TOKEN_TTL_MS);
  }

  private generateToken(): string {
    return crypto.randomBytes(INVITATION.TOKEN_BYTES).toString('hex');
  }

  /** Só dígitos, como o `User.phone`; vazio vira `null`. A máscara é apresentação. */
  private normalizePhone(phone: string | null | undefined): string | null {
    const digits = onlyDigits(phone ?? '');

    return digits === '' ? null : digits;
  }

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }
}

/** Linha de usuário devolvida pela criação, no formato que `issueSession` consome. */
type SessionUserRow = Awaited<ReturnType<PrismaService['client']['user']['create']>>;
