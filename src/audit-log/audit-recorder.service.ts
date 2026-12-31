import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { buildAuditDetails } from './audit-details.util';
import type { AuditEntry, AuditExportEntry, AuditTransaction } from './interfaces/audit-entry.interface';

/**
 * Único caminho de gravação em `audit_logs`; o lint recusa `auditLog` fora desta pasta.
 *
 * O registro entra na transação da escrita que ele descreve: se um dos dois falhar, nenhum fica. O que
 * vai para `details` é decidido por `audit-fields.ts`, que não deixa passar valor de campo pessoal.
 */
@Injectable()
export class AuditRecorder {
  private readonly logger = new Logger(AuditRecorder.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(tx: AuditTransaction, entry: AuditEntry): Promise<void> {
    await tx.auditLog.create({ data: this.toRow(entry) });
  }

  async recordMany(tx: AuditTransaction, entries: AuditEntry[]): Promise<void> {
    if (entries.length === 0) {
      return;
    }

    await tx.auditLog.createMany({ data: entries.map((entry) => this.toRow(entry)) });
  }

  /**
   * Registra um arquivo exportado. Exportar não altera dado, então não há transação a compartilhar: chame
   * com `await` antes de devolver o arquivo. Sem registro não há entrega, e quem pediu recebe `500`; a causa
   * fica só no log.
   */
  async recordExport({ entity, entityId, userId, metadata }: AuditExportEntry): Promise<void> {
    try {
      await this.prisma.client.auditLog.create({
        data: {
          action: 'EXPORT',
          entity,
          entityId,
          userId,
          details: buildAuditDetails(entity, { newValues: metadata }),
        },
      });
    } catch (err: unknown) {
      this.logger.error({ err, entity, entityId }, 'Falha ao registrar exportação na auditoria');
      throw new InternalServerErrorException('Não foi possível gerar o arquivo. Tente novamente em instantes.');
    }
  }

  private toRow({
    action,
    entity,
    entityId,
    userId,
    oldValues,
    newValues,
    actor,
  }: AuditEntry): Prisma.AuditLogCreateManyInput {
    return {
      action,
      entity,
      entityId,
      userId,
      details: buildAuditDetails(entity, { oldValues, newValues, actor }),
    };
  }
}
