import { createHmac, hkdfSync } from 'crypto';
import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { normalizeEmail } from '../common/validators/email.transform';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { LOGIN_THROTTLE, LOGIN_THROTTLED_CODE } from './login-throttle.constants';

/** Finalidade da chave derivada: outro uso do mesmo segredo raiz teria outro rótulo e outra chave. */
const KEY_PURPOSE = 'suoac:login-throttle:v1';
const KEY_LENGTH = 32;
/** Começo do HMAC que vai ao log: basta para ligar linhas do mesmo e-mail. */
const LOG_KEY_LENGTH = 12;

/**
 * Contém erros repetidos de senha contra uma mesma conta, venham de quantos endereços vierem (SUC-177).
 *
 * A chave é o e-mail digitado, nunca a conta: e-mail sem cadastro e conta desativada contam igual, e por
 * isso a resposta de limite não diz quem tem conta.
 */
@Injectable()
export class LoginThrottleService {
  private readonly logger = new Logger(LoginThrottleService.name);
  private readonly key: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    const pepper = config.get<string>('PASSWORD_PEPPER');

    if (!pepper) {
      throw new Error('PASSWORD_PEPPER environment variable is not set');
    }

    // Chave própria derivada por HKDF: dispensa variável de ambiente nova sem usar o pepper em outro fim.
    this.key = Buffer.from(hkdfSync('sha256', pepper, '', KEY_PURPOSE, KEY_LENGTH));
  }

  /**
   * Conta a tentativa como erro **antes** de a senha ser conferida; o login certo apaga a contagem em
   * seguida (`clear`). Contar só depois deixaria tentativas simultâneas passarem todas pela mesma contagem.
   *
   * Tudo cabe num comando: a trava da linha serializa as simultâneas sem segurar conexão durante o Argon2.
   * Tentativa feita na espera não é contada nem a prolonga.
   */
  async registerAttempt(email: string, now = new Date()): Promise<void> {
    const keyHash = this.hashEmail(email);
    const waits = [...LOGIN_THROTTLE.WAIT_SECONDS_BY_FAILURE];
    const attemptedAt = now.toISOString();
    const resetBefore = new Date(now.getTime() - LOGIN_THROTTLE.RESET_MS).toISOString();

    // `wait = 0` vem à parte: entre simultâneas, a que chega depois à trava pode ter o relógio um pouco atrás.
    const accepted = await this.prisma.client.$executeRaw`
      INSERT INTO login_throttles AS t (key_hash, failed_attempts, last_failed_at)
      VALUES (${keyHash}, 1, ${attemptedAt}::timestamp(3))
      ON CONFLICT (key_hash) DO UPDATE SET
        failed_attempts = CASE
          WHEN t.last_failed_at <= ${resetBefore}::timestamp(3) THEN 1
          ELSE t.failed_attempts + 1
        END,
        last_failed_at = GREATEST(t.last_failed_at, EXCLUDED.last_failed_at)
      WHERE (${waits}::int[])[LEAST(t.failed_attempts, ${waits.length}::int)] = 0
        OR t.last_failed_at
          + make_interval(secs => (${waits}::int[])[LEAST(t.failed_attempts, ${waits.length}::int)])
          <= EXCLUDED.last_failed_at
    `;

    if (accepted > 0) {
      return;
    }

    const retryAfterSeconds = await this.remainingSeconds(keyHash, now);
    this.logger.warn(`Login em espera por excesso de erros — chave=${keyHash.slice(0, LOG_KEY_LENGTH)}`);

    throw this.throttledException(retryAfterSeconds);
  }

  /** Identifica o e-mail no log quando não há usuário: HMAC curto, que sem a chave não se confere por tentativa. */
  logKeyFor(email: string): string {
    return this.hashEmail(email).slice(0, LOG_KEY_LENGTH);
  }

  /** Zera a contagem. Dentro de uma transação, passe o `tx` dela. */
  clear(
    email: string,
    db: Pick<Prisma.TransactionClient, 'loginThrottle'> = this.prisma.client,
  ): Prisma.PrismaPromise<Prisma.BatchPayload> {
    return db.loginThrottle.deleteMany({ where: { keyHash: this.hashEmail(email) } });
  }

  /** De hora em hora, e não por dia: e-mails inventados também criam linha, e ela só vale até `RESET_MS`. */
  @Cron(CronExpression.EVERY_HOUR, { name: 'login-throttles-purge' })
  async handlePurgeCron(): Promise<void> {
    // Exceção que escapa do cron sai por `console.error` da lib, fora do Pino.
    try {
      await this.purgeStale();
    } catch (err: unknown) {
      this.logger.error({ err }, 'Falha ao purgar contagens de erro de login');
    }
  }

  async purgeStale(now = new Date()): Promise<void> {
    const { count } = await this.prisma.client.loginThrottle.deleteMany({
      where: { lastFailedAt: { lte: new Date(now.getTime() - LOGIN_THROTTLE.RESET_MS) } },
    });

    if (count > 0) {
      this.logger.log(`Contagens de erro de login purgadas — count=${count}`);
    }
  }

  private hashEmail(email: string): string {
    return createHmac('sha256', this.key).update(normalizeEmail(email)).digest('hex');
  }

  private async remainingSeconds(keyHash: string, now: Date): Promise<number> {
    const row = await this.prisma.client.loginThrottle.findUnique({ where: { keyHash } });

    // Um login certo pode ter apagado a linha entre as duas consultas: basta tentar de novo.
    if (!row) {
      return 1;
    }

    const waitMs = this.waitSecondsFor(row.failedAttempts) * 1000;

    return Math.max(1, Math.ceil((row.lastFailedAt.getTime() + waitMs - now.getTime()) / 1000));
  }

  private waitSecondsFor(failedAttempts: number): number {
    const waits = LOGIN_THROTTLE.WAIT_SECONDS_BY_FAILURE;

    return waits[Math.min(failedAttempts, waits.length) - 1] ?? 0;
  }

  private throttledException(retryAfterSeconds: number): HttpException {
    return new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        code: LOGIN_THROTTLED_CODE,
        message: 'Muitas tentativas de login. Aguarde antes de tentar novamente.',
        error: 'Too Many Requests',
        retryAfterSeconds,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
