/** Lugares por ônibus. Repetida no front, que desenha a planta de 46 lugares. */
export const DEFAULT_BUS_CAPACITY = 46;

/** Máximo de ônibus por dia em cada envio, não o total do dia. Repetida no front. */
export const MAX_BUSES_PER_DAY_BATCH = 50;

/** Tamanho da identificação do ônibus (empresa ou placa). Repetida no front. */
export const BUS_LABEL_MAX_LENGTH = 100;

/** Ocupação, em % da capacidade, a partir da qual o dia entra em alerta. Repetida no front. */
export const OCCUPANCY_WARNING_THRESHOLD = 80;

/** Ocupação, em % da capacidade, a partir da qual o dia é crítico. Repetida no front. */
export const OCCUPANCY_CRITICAL_THRESHOLD = 95;
