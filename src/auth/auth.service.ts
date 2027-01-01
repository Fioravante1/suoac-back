import * as crypto from 'crypto';
import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import { EmailSender } from '../common/email/email-sender';
import { HashingService } from '../common/hashing/hashing.service';
import { PrismaService } from '../prisma/prisma.service';
import type { UserResponse } from '../users/interfaces/user-response.interface';
import { lockUser } from '../users/user-lock.util';
import { UsersService } from '../users/users.service';
import type { ChangePasswordDto } from './dto/change-password.dto';
import type { LoginDto } from './dto/login.dto';
import type { RefreshTokenDto } from './dto/refresh-token.dto';
import type {
  AuthResponse,
  ChangePasswordResponse,
  PasswordChangeContextResponse,
} from './interfaces/auth-response.interface';
import type { JwtPayload } from './interfaces/jwt-payload.interface';
import type { SessionUser } from './interfaces/session-user.interface';
import { LoginThrottleService } from './login-throttle.service';
import { buildPasswordChangedEmail } from './password-changed-email.template';
import { PASSWORD_CHANGE } from './password-change.constants';

// Hash Argon2id válido (mesmos parâmetros do projeto) usado apenas para equalizar
// o tempo de resposta do login quando o usuário não existe / não tem senha,
// evitando enumeração de usuários por timing. Não corresponde a nenhuma senha real.
const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$UUeNV1VU3Ys5g15MkztWiw$EA9uTWeToONrxVCW6rzSJt6DW2YOFy2C52jXe8A/k5M';

/** Client dentro de uma transação interativa do Prisma. */
type PrismaTransaction = Parameters<Parameters<PrismaService['client']['$transaction']>[0]>[0];

type CurrentPasswordCheck =
  | { status: 'valid' }
  | { status: 'locked'; lockedUntil: Date }
  | { status: 'wrong'; attempts: Date[] };

/** Teto de dispositivos simultâneos por usuário: ao passar, as sessões menos usadas caem (SUC-77). */
const MAX_SESSIONS_PER_USER = 10;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly jwtSecret: string;
  private readonly jwtRefreshSecret: string;
  private readonly jwtExpiration: number;
  private readonly jwtRefreshExpiration: number;
  private readonly jwtExtendedRefreshExpiration: number;

  constructor(
    private readonly usersService: UsersService,
    private readonly hashingService: HashingService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
    private readonly auditRecorder: AuditRecorder,
    private readonly emailSender: EmailSender,
    private readonly loginThrottle: LoginThrottleService,
  ) {
    const jwtSecret = this.configService.get<string>('JWT_SECRET');
    const jwtRefreshSecret = this.configService.get<string>('JWT_REFRESH_SECRET');

    if (!jwtSecret) {
      throw new Error('JWT_SECRET environment variable is not set');
    }
    if (!jwtRefreshSecret) {
      throw new Error('JWT_REFRESH_SECRET environment variable is not set');
    }

    this.jwtSecret = jwtSecret;
    this.jwtRefreshSecret = jwtRefreshSecret;
    this.jwtExpiration = parseInt(this.configService.get<string>('JWT_EXPIRATION') ?? '900', 10);
    this.jwtRefreshExpiration = this.readSeconds('JWT_REFRESH_EXPIRATION', '604800');
    this.jwtExtendedRefreshExpiration = this.readSeconds('JWT_EXTENDED_REFRESH_EXPIRATION', '2592000');
  }

  /** Lê uma duração em segundos e falha na subida se o valor não for um inteiro positivo. */
  private readSeconds(key: string, fallback: string): number {
    const seconds = parseInt(this.configService.get<string>(key) ?? fallback, 10);

    if (!Number.isInteger(seconds) || seconds <= 0) {
      throw new Error(`${key} must be a positive integer (seconds)`);
    }

    return seconds;
  }

  async login(dto: LoginDto): Promise<AuthResponse> {
    // Antes de buscar a conta e de conferir a senha: durante a espera nem a senha certa entra, e a
    // recusa não tem como revelar que ela estava certa nem que a conta existe.
    await this.loginThrottle.registerAttempt(dto.email);

    const user = await this.usersService.findByEmailForAuth(dto.email);

    if (!user || !user.isActive || !user.passwordHash) {
      // Executa um verify "dummy" para que o tempo de resposta seja indistinguível
      // do caminho de senha incorreta, prevenindo enumeração de usuários por timing.
      await this.hashingService.verify(DUMMY_PASSWORD_HASH, dto.password).catch(() => false);
      const subject = user ? `userId=${user.id}` : `chave=${this.loginThrottle.logKeyFor(dto.email)}`;
      this.logger.warn(`Tentativa de login falhou — ${subject}`);
      throw new UnauthorizedException('Credenciais invalidas');
    }

    const isPasswordValid = await this.hashingService.verify(user.passwordHash, dto.password);

    if (!isPasswordValid) {
      this.logger.warn(`Senha incorreta — userId=${user.id}`);
      throw new UnauthorizedException('Credenciais invalidas');
    }

    await this.loginThrottle.clear(dto.email);
    await this.upgradePasswordHash(user.id, user.passwordHash, dto.password);

    const session = await this.issueSession(user, { extended: dto.rememberMe ?? false });

    this.logger.log(`Login bem-sucedido — userId=${user.id}`);

    return session;
  }

  /**
   * Refaz o hash de quem entrou com parâmetros antigos do Argon2. A senha é a mesma, então nenhuma sessão
   * cai e `passwordChangedAt` não muda. Falha aqui não impede o login: a próxima entrada tenta de novo.
   */
  private async upgradePasswordHash(userId: string, currentHash: string, password: string): Promise<void> {
    try {
      if (!this.hashingService.needsRehash(currentHash)) {
        return;
      }

      const passwordHash = await this.hashingService.hash(password);

      // Condicionado ao hash lido: uma senha trocada nesse meio-tempo não pode ser desfeita.
      const { count } = await this.prisma.client.user.updateMany({
        where: { id: userId, passwordHash: currentHash },
        data: { passwordHash },
      });

      if (count > 0) {
        this.logger.log(`Hash de senha atualizado — userId=${userId}`);
      }
    } catch (err: unknown) {
      this.logger.error({ err, userId }, 'Falha ao atualizar o hash de senha');
    }
  }

  async refreshTokens(dto: RefreshTokenDto): Promise<AuthResponse> {
    let payload: { sub: string; sid?: string };

    try {
      payload = await this.jwtService.verifyAsync<{ sub: string; sid?: string }>(dto.refreshToken, {
        secret: this.jwtRefreshSecret,
      });
    } catch {
      throw new UnauthorizedException('Refresh token invalido');
    }

    // Refresh emitido antes das sessões por dispositivo (SUC-77) não traz `sid`:
    // não há linha para ele, e a pessoa entra de novo uma vez.
    if (!payload.sid) {
      throw new UnauthorizedException('Refresh token invalido');
    }

    const session = await this.prisma.client.session.findFirst({
      where: { id: payload.sid, userId: payload.sub },
      include: { user: true },
    });

    if (!session || !session.user.isActive || session.expiresAt <= new Date()) {
      throw new UnauthorizedException('Refresh token invalido');
    }

    if (this.hashRefreshToken(dto.refreshToken) !== session.refreshTokenHash) {
      // Só recusa, sem apagar a sessão: duas abas que renovam juntas apresentam o
      // mesmo token, e a perdedora não pode derrubar a sessão que a vencedora acabou de rotacionar.
      this.logger.warn(`Refresh token reutilizado ou invalido — userId=${session.userId} sessionId=${session.id}`);
      throw new UnauthorizedException('Refresh token invalido');
    }

    // A renovação preserva o modo da sessão, guardado na própria linha.
    const issued = await this.rotateSession(session.user, session);

    this.logger.log(`Tokens renovados — userId=${session.userId} sessionId=${session.id}`);

    return issued;
  }

  /** Encerra só a sessão de quem saiu; as dos outros dispositivos seguem abertas. */
  async logout(userId: string, sessionId?: string): Promise<void> {
    // Access token emitido antes das sessões por dispositivo não traz `sid`, e a
    // sessão dele nem existe na tabela: não há o que apagar.
    if (sessionId) {
      await this.prisma.client.session.deleteMany({ where: { id: sessionId, userId } });
    }

    this.logger.log(`Logout — userId=${userId}`);
  }

  /**
   * Dados da tela de troca voluntária: última alteração, outros dispositivos
   * conectados e o estado do limite de erros de senha atual.
   */
  async getPasswordChangeContext(
    userId: string,
    currentSessionId?: string,
    now = new Date(),
  ): Promise<PasswordChangeContextResponse> {
    const [user, otherSessions, attempts] = await Promise.all([
      this.prisma.client.user.findUnique({ where: { id: userId }, select: { passwordChangedAt: true } }),
      this.prisma.client.session.aggregate({
        where: this.otherActiveSessions(userId, currentSessionId, now),
        _count: { _all: true },
        _max: { lastUsedAt: true },
      }),
      this.findRecentAttempts(this.prisma.client, userId, now),
    ]);

    const lockedUntil = this.lockedUntil(attempts);

    return {
      passwordChangedAt: user?.passwordChangedAt ?? null,
      otherActiveSessionsCount: otherSessions._count._all,
      lastOtherSessionAt: otherSessions._max.lastUsedAt,
      lockedUntil,
      remainingAttempts: Math.max(0, PASSWORD_CHANGE.MAX_ATTEMPTS - attempts.length),
    };
  }

  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
    extended = false,
    currentSessionId?: string,
  ): Promise<ChangePasswordResponse> {
    const user = await this.prisma.client.user.findUnique({ where: { id: userId } });

    if (!user || !user.isActive || !user.passwordHash) {
      this.logger.warn(`Troca de senha falhou — usuário inválido userId=${userId}`);
      throw new UnauthorizedException('Credenciais invalidas');
    }

    // Janela, Argon2 e registro do erro rodam sob um lock por usuário: sem ele,
    // pedidos simultâneos leriam todos a mesma contagem e passariam do limite.
    const check = await this.checkCurrentPassword(userId, user.passwordHash, dto.currentPassword);

    if (check.status === 'locked') {
      this.logger.warn(`Troca de senha bloqueada por excesso de erros — userId=${userId}`);
      throw this.lockedException(check.lockedUntil);
    }

    if (check.status === 'wrong') {
      this.logger.warn(
        `Senha atual incorreta na troca de senha — userId=${userId} tentativas=${check.attempts.length}`,
      );
      throw this.wrongCurrentPasswordException(check.attempts);
    }

    const isSamePassword = await this.hashingService.verify(user.passwordHash, dto.newPassword);

    if (isSamePassword) {
      throw new UnprocessableEntityException('A nova senha deve ser diferente da atual');
    }

    const newPasswordHash = await this.hashingService.hash(dto.newPassword);
    const revokeOtherSessions = dto.revokeOtherSessions ?? true;
    const changedAt = new Date();

    const { updatedUser, revokedSessionsCount } = await this.applyPasswordChange({
      userId,
      hadToChangePassword: user.mustChangePassword,
      newPasswordHash,
      changedAt,
      revokeOtherSessions,
      currentSessionId,
    });

    this.logger.log(`Senha alterada — userId=${userId} revokeOtherSessions=${revokeOtherSessions}`);

    // Quem acabou de trocar a senha temporária do primeiro acesso não tem do que
    // ser avisado: não houve senha anterior em uso.
    if (!user.mustChangePassword) {
      this.notifyPasswordChanged(user.email, user.name, userId, changedAt, revokeOtherSessions);
    }

    // Revogando, o token nasce com a versão já incrementada, para a sessão que
    // trocou a senha continuar válida enquanto as demais caem no próximo request.
    // Sem revogar, a versão não muda e o token só reflete a senha nova.
    // Vem depois do aviso: a senha já mudou, mesmo que a sessão nova seja recusada.
    const session = await this.issueSession(updatedUser, { extended });

    return { ...session, revokedSessionsCount, changedAt };
  }

  /** Remove erros antigos: só valem dentro da janela do limite, depois disso são lixo. */
  @Cron(CronExpression.EVERY_DAY_AT_4AM, { name: 'password-change-attempts-purge' })
  async handlePurgeCron(): Promise<void> {
    // Exceção que escapa do cron sai por `console.error` da lib, fora do Pino.
    try {
      await this.purgeStaleAttempts();
    } catch (err: unknown) {
      this.logger.error({ err }, 'Falha ao purgar tentativas de troca de senha');
    }
  }

  async purgeStaleAttempts(): Promise<void> {
    const threshold = new Date(Date.now() - PASSWORD_CHANGE.RETENTION_MS);
    const { count } = await this.prisma.client.passwordChangeAttempt.deleteMany({
      where: { createdAt: { lt: threshold } },
    });

    if (count > 0) {
      this.logger.log(`Tentativas de troca de senha purgadas — count=${count}`);
    }
  }

  /**
   * Janela, verificação da senha atual e registro do erro numa transação só,
   * serializada por usuário com um advisory lock (mesmo padrão do pedido de
   * redefinição por e-mail). O erro é gravado aqui dentro, e a exceção sai
   * depois: lançá-la na transação desfaria o próprio registro.
   */
  private async checkCurrentPassword(
    userId: string,
    passwordHash: string,
    currentPassword: string,
  ): Promise<CurrentPasswordCheck> {
    return this.prisma.client.$transaction(async (tx): Promise<CurrentPasswordCheck> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;

      const now = new Date();
      const previous = await this.findRecentAttempts(tx, userId, now);
      const lockedUntil = this.lockedUntil(previous);

      if (lockedUntil) {
        return { status: 'locked', lockedUntil };
      }

      if (await this.hashingService.verify(passwordHash, currentPassword)) {
        return { status: 'valid' };
      }

      await tx.passwordChangeAttempt.create({ data: { userId, createdAt: now } });

      return { status: 'wrong', attempts: [...previous, now] };
    });
  }

  /** `429` se o erro que acabou de ser gravado fechou a janela, `401` com as tentativas que restam senão. */
  private wrongCurrentPasswordException(attempts: Date[]): HttpException {
    const lockedUntil = this.lockedUntil(attempts);

    if (lockedUntil) {
      return this.lockedException(lockedUntil);
    }

    return new UnauthorizedException({
      statusCode: HttpStatus.UNAUTHORIZED,
      code: 'INVALID_CURRENT_PASSWORD',
      message: 'Senha atual incorreta',
      error: 'Unauthorized',
      remainingAttempts: PASSWORD_CHANGE.MAX_ATTEMPTS - attempts.length,
    });
  }

  /**
   * Grava a senha nova e fecha as sessões. Revogando, as outras sessões ativas
   * são apagadas primeiro, e é o `count` desse delete que vira
   * `revokedSessionsCount`: contar antes deixaria a conta divergir do que foi
   * de fato apagado.
   *
   * O incremento de `sessionVersion` é feito pelo banco e a versão nova é lida
   * de volta da própria escrita: calcular `user.sessionVersion + 1` em memória
   * faria duas trocas concorrentes gravarem o mesmo incremento.
   *
   * Revogando ou não, a sessão de quem trocou a senha é apagada e reaberta logo
   * depois, com tokens novos. Mantendo as outras, a versão não muda.
   */
  private async applyPasswordChange(params: {
    userId: string;
    hadToChangePassword: boolean;
    newPasswordHash: string;
    changedAt: Date;
    revokeOtherSessions: boolean;
    currentSessionId?: string;
  }): Promise<{ updatedUser: SessionUser; revokedSessionsCount: number }> {
    const { userId, hadToChangePassword, newPasswordHash, changedAt, revokeOtherSessions, currentSessionId } = params;
    const data = { passwordHash: newPasswordHash, mustChangePassword: false, passwordChangedAt: changedAt };

    const auditEntry = {
      action: 'UPDATE',
      entity: 'User',
      entityId: userId,
      userId,
      oldValues: { mustChangePassword: hadToChangePassword },
    } as const;

    if (!revokeOtherSessions) {
      return this.prisma.client.$transaction(async (tx) => {
        const updatedUser = await tx.user.update({ where: { id: userId }, data });
        await tx.session.deleteMany({
          where: { userId, id: { in: currentSessionId ? [currentSessionId] : [] } },
        });
        await tx.passwordChangeAttempt.deleteMany({ where: { userId } });
        await this.auditRecorder.record(tx, {
          ...auditEntry,
          newValues: { mustChangePassword: false, revokeOtherSessions, revokedSessionsCount: 0 },
        });

        return { updatedUser, revokedSessionsCount: 0 };
      });
    }

    return this.prisma.client.$transaction(async (tx) => {
      const { count: revokedSessionsCount } = await tx.session.deleteMany({
        where: this.otherActiveSessions(userId, currentSessionId, changedAt),
      });
      const updatedUser = await tx.user.update({
        where: { id: userId },
        data: { ...data, sessionVersion: { increment: 1 } },
      });
      await tx.session.deleteMany({ where: { userId } });
      await tx.passwordChangeAttempt.deleteMany({ where: { userId } });
      await this.auditRecorder.record(tx, {
        ...auditEntry,
        newValues: { mustChangePassword: false, revokeOtherSessions, revokedSessionsCount },
      });

      return { updatedUser, revokedSessionsCount };
    });
  }

  private lockedException(lockedUntil: Date): HttpException {
    return new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        code: 'PASSWORD_CHANGE_LOCKED',
        message: 'Muitas tentativas incorretas. Aguarde antes de tentar novamente.',
        error: 'Too Many Requests',
        lockedUntil: lockedUntil.toISOString(),
        retryAfterSeconds: Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 1000)),
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /** Instantes dos erros dentro da janela, do mais antigo para o mais novo. */
  private async findRecentAttempts(
    client: Pick<PrismaTransaction, 'passwordChangeAttempt'>,
    userId: string,
    now: Date,
  ): Promise<Date[]> {
    const rows = await client.passwordChangeAttempt.findMany({
      where: { userId, createdAt: { gt: new Date(now.getTime() - PASSWORD_CHANGE.WINDOW_MS) } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });

    return rows.map(({ createdAt }) => createdAt);
  }

  /** O bloqueio cai quando o erro que o completou sai da janela, e não só o mais antigo. */
  private lockedUntil(attempts: Date[]): Date | null {
    if (attempts.length < PASSWORD_CHANGE.MAX_ATTEMPTS) {
      return null;
    }

    const decisive = attempts[attempts.length - PASSWORD_CHANGE.MAX_ATTEMPTS];

    return decisive ? new Date(decisive.getTime() + PASSWORD_CHANGE.WINDOW_MS) : null;
  }

  private otherActiveSessions(
    userId: string,
    currentSessionId: string | undefined,
    now: Date,
  ): { userId: string; expiresAt: { gt: Date }; id?: { not: string } } {
    return {
      userId,
      expiresAt: { gt: now },
      ...(currentSessionId && { id: { not: currentSessionId } }),
    };
  }

  /** Aviso de segurança fora do request: falha de envio não desfaz uma troca já feita. */
  private notifyPasswordChanged(
    email: string,
    name: string,
    userId: string,
    changedAt: Date,
    otherSessionsRevoked: boolean,
  ): void {
    void this.emailSender
      .send(buildPasswordChangedEmail(email, name, changedAt, otherSessionsRevoked))
      .catch((err: unknown) => this.logger.error({ err, userId }, 'Falha ao enviar e-mail de senha alterada'));
  }

  /**
   * Abre uma sessão nova: uma linha em `sessions` e o par de tokens.
   *
   * É o caminho de nascimento de sessão — login, troca de senha, convite e
   * autocadastro de circuito (SUC-37) passam por aqui. A renovação usa
   * `rotateSession`, que mantém a linha.
   *
   * `extended` marca a sessão de "manter conectado" (SUC-39) e define a duração
   * do refresh token. Fica na linha da sessão, nunca no `User`: vale só para o
   * dispositivo que a pediu e não vaza para as outras sessões do mesmo usuário.
   *
   * `user` foi lido antes, e a conferência da senha demora. Por isso a conta é travada e conferida de novo na
   * transação que grava a sessão: se ela mudou nesse intervalo, quem chamou recebe `401` e entra de novo.
   */
  async issueSession(user: SessionUser, options: { extended?: boolean } = {}): Promise<AuthResponse> {
    const extended = options.extended ?? false;
    const sessionId = crypto.randomUUID();
    const tokens = await this.generateTokens(user, sessionId, extended);

    await this.prisma.client.$transaction(async (tx) => {
      await lockUser(tx, user.id);
      const unchanged = await tx.user.findFirst({
        where: { id: user.id, isActive: true, sessionVersion: user.sessionVersion },
        select: { id: true },
      });

      if (!unchanged) {
        this.logger.warn(`Sessão recusada: a conta mudou durante a entrada — userId=${user.id}`);
        throw new UnauthorizedException('Credenciais invalidas');
      }

      await tx.session.create({
        data: {
          id: sessionId,
          userId: user.id,
          refreshTokenHash: this.hashRefreshToken(tokens.refreshToken),
          extended,
          expiresAt: this.sessionExpiry(extended),
        },
      });
    });

    await this.pruneSessions(user.id);

    return this.toAuthResponse(user, tokens, extended);
  }

  /** Troca os tokens da sessão existente. Dois refresh simultâneos com o mesmo token: só um vence. */
  private async rotateSession(
    user: SessionUser,
    session: { id: string; refreshTokenHash: string; extended: boolean },
  ): Promise<AuthResponse> {
    const tokens = await this.generateTokens(user, session.id, session.extended);

    const { count } = await this.prisma.client.session.updateMany({
      where: { id: session.id, refreshTokenHash: session.refreshTokenHash },
      data: {
        refreshTokenHash: this.hashRefreshToken(tokens.refreshToken),
        expiresAt: this.sessionExpiry(session.extended),
        lastUsedAt: new Date(),
      },
    });

    if (count === 0) {
      throw new UnauthorizedException('Refresh token invalido');
    }

    return this.toAuthResponse(user, tokens, session.extended);
  }

  /** Apaga as sessões vencidas e, passando do teto, as menos usadas. */
  private async pruneSessions(userId: string): Promise<void> {
    await this.prisma.client.session.deleteMany({ where: { userId, expiresAt: { lte: new Date() } } });

    const surplus = await this.prisma.client.session.findMany({
      where: { userId },
      orderBy: { lastUsedAt: 'desc' },
      skip: MAX_SESSIONS_PER_USER,
      select: { id: true },
    });

    if (surplus.length === 0) {
      return;
    }

    await this.prisma.client.session.deleteMany({ where: { id: { in: surplus.map(({ id }) => id) } } });
  }

  private sessionExpiry(extended: boolean): Date {
    return new Date(Date.now() + this.refreshTtl(extended) * 1000);
  }

  private toAuthResponse(
    user: SessionUser,
    tokens: { accessToken: string; refreshToken: string },
    extended: boolean,
  ): AuthResponse {
    return {
      ...tokens,
      extendedSession: extended,
      refreshExpiresIn: this.refreshTtl(extended),
      user: this.toUserResponse(user),
    };
  }

  private async generateTokens(
    user: {
      id: string;
      email: string;
      role: string;
      circuitId: string;
      congregationId: string | null;
      mustChangePassword: boolean;
      sessionVersion: number;
    },
    sessionId: string,
    extended: boolean,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const congregationIds = await this.loadUserCongregationIds(user.id, user.circuitId, user.congregationId);
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
      circuitId: user.circuitId,
      congregationId: user.congregationId,
      ...(congregationIds.length > 0 && { congregationIds }),
      mustChangePassword: user.mustChangePassword,
      sessionVersion: user.sessionVersion,
      sid: sessionId,
      ...(extended && { extended }),
    };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload, {
        secret: this.jwtSecret,
        expiresIn: this.jwtExpiration,
      }),
      this.jwtService.signAsync(
        // `jti` aleatório: sem ele, dois tokens da mesma sessão assinados no mesmo segundo
        // seriam idênticos, e a rotação não mudaria o hash.
        { sub: user.id, sid: sessionId, jti: crypto.randomUUID() },
        {
          secret: this.jwtRefreshSecret,
          expiresIn: this.refreshTtl(extended),
        },
      ),
    ]);

    return { accessToken, refreshToken };
  }

  private async loadUserCongregationIds(
    userId: string,
    circuitId: string,
    primaryCongregationId: string | null,
  ): Promise<string[]> {
    const links = await this.prisma.client.userCongregation.findMany({
      where: {
        userId,
        congregation: { circuitId, isActive: true },
      },
      select: { congregationId: true },
    });

    const linkedIds = links.map((link) => link.congregationId);
    const ids = new Set<string>(primaryCongregationId ? [primaryCongregationId, ...linkedIds] : linkedIds);

    return Array.from(ids);
  }

  /** Única fonte do tempo de vida do refresh: o `exp` do token e o `maxAge` do cookie saem daqui. */
  private refreshTtl(extended: boolean): number {
    return extended ? this.jwtExtendedRefreshExpiration : this.jwtRefreshExpiration;
  }

  private hashRefreshToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private toUserResponse(user: {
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
  }): UserResponse {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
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
