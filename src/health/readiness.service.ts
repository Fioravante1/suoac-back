import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export const READINESS_TIMEOUT_MS = 2000;

@Injectable()
export class ReadinessService {
  private readonly logger = new Logger(ReadinessService.name);
  private pendingCheck?: Promise<void>;

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Confere se o banco responde. Chamadas simultâneas dividem a mesma consulta: a rota é pública, e com o banco
   * travado cada chamada prenderia uma conexão do pool.
   */
  async assertReady(): Promise<void> {
    this.pendingCheck ??= this.queryDatabase().finally(() => {
      this.pendingCheck = undefined;
    });

    try {
      await this.pendingCheck;
    } catch {
      throw new ServiceUnavailableException('Serviço indisponível no momento');
    }
  }

  private async queryDatabase(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Banco sem resposta em ${READINESS_TIMEOUT_MS} ms`)),
        READINESS_TIMEOUT_MS,
      );
    });

    try {
      await Promise.race([this.prisma.client.$queryRaw`SELECT 1`, timeout]);
    } catch (error) {
      // O motivo fica só no log: a resposta é pública e não pode descrever o banco.
      this.logger.error({ err: error }, 'Banco de dados inacessível');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
