export interface EventRetentionPurgeResult {
  /** Total de eventos removidos na execução. */
  purged: number;
  /** Eventos finalizados removidos (último dia há mais de 2 anos). */
  finished: number;
  /** Eventos cancelados removidos (cancelados há mais de 2 anos). */
  cancelled: number;
}
