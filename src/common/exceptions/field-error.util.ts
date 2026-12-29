import { STATUS_CODES } from 'node:http';

/** Código de máquina dos erros de evento que o front trata sem ler a mensagem. */
export const EVENT_ERROR_CODES = {
  FIELD_NOT_EDITABLE: 'EVENT_FIELD_NOT_EDITABLE',
  FIELD_ROLE_RESTRICTED: 'EVENT_FIELD_ROLE_RESTRICTED',
  STATUS_INVALID: 'EVENT_STATUS_INVALID',
  DAY_CANCELLED: 'EVENT_DAY_CANCELLED',
  SEAT_TAKEN: 'SEAT_TAKEN',
  CONGREGATIONS_REQUIRED: 'EVENT_CONGREGATIONS_REQUIRED',
  CONGREGATIONS_CONFLICT: 'EVENT_CONGREGATIONS_CONFLICT',
  CONGREGATION_INVALID: 'EVENT_CONGREGATION_INVALID',
  CONGREGATION_HAS_ENROLLMENTS: 'CONGREGATION_HAS_ENROLLMENTS',
  CONGREGATION_NOT_PARTICIPATING: 'CONGREGATION_NOT_PARTICIPATING',
} as const;

export interface FieldErrorDetails {
  /** Campo do payload que causou o erro; o front pinta o erro nele. */
  field?: string;
  code?: string;
  /** Todos os campos recusados, quando houver mais de um (`field` aponta o primeiro). */
  fields?: { field: string; message: string }[];
}

/**
 * Corpo de erro com `field`/`code`/`fields`, o formato que o `AllExceptionsFilter` repassa. Vai
 * como argumento de uma `HttpException` (`new UnprocessableEntityException(fieldErrorBody(...))`).
 */
export function fieldErrorBody(
  statusCode: number,
  message: string,
  details: FieldErrorDetails,
): { statusCode: number; message: string; error: string } & FieldErrorDetails {
  return { statusCode, message, error: STATUS_CODES[statusCode] ?? 'Error', ...details };
}
