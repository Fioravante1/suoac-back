import type { Prisma } from '../../generated/prisma/client';
import type { AuditDetailsInput } from '../audit-details.util';
import type { AuditEntity, AuditExportEntity, AuditSnapshot } from '../audit-fields';

export type AuditAction = 'CREATE' | 'UPDATE' | 'DELETE' | 'DEACTIVATE';

/**
 * Cliente de dentro de uma transação. O cliente raiz tem `$connect` e por isso não é aceito: passá-lo
 * gravaria o registro fora da transação da escrita.
 */
export type AuditTransaction = Pick<Prisma.TransactionClient, 'auditLog'> & { readonly $connect?: never };

interface EntryFor<TEntity extends AuditEntity> extends AuditDetailsInput<TEntity> {
  action: AuditAction;
  entity: TEntity;
  entityId: string;
  /** `null` quando quem agiu foi o sistema ou alguém sem conta; nesse caso, informe `actor`. */
  userId: string | null;
}

interface ExportEntryFor<TEntity extends AuditExportEntity> {
  entity: TEntity;
  entityId: string;
  userId: string;
  metadata: AuditSnapshot<TEntity>;
}

/** União por entidade: `entity` define quais campos `oldValues` e `newValues` aceitam. */
export type AuditEntry = { [TEntity in AuditEntity]: EntryFor<TEntity> }[AuditEntity];
export type AuditExportEntry = { [TEntity in AuditExportEntity]: ExportEntryFor<TEntity> }[AuditExportEntity];
