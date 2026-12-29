/** Máximo de linhas por importação; acima disso o envio é recusado com `400`. */
export const PASSENGER_IMPORT_MAX_ROWS = 500;

/** Tempo limite da transação da confirmação, contando a espera pela trava do evento. */
export const PASSENGER_IMPORT_TRANSACTION_TIMEOUT_MS = 15_000;

/** Código de máquina do `422` com a lista de linhas recusadas em `invalidRows`. */
export const PASSENGER_IMPORT_INVALID_ROWS_CODE = 'PASSENGER_IMPORT_INVALID_ROWS';
