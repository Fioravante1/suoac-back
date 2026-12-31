import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { ErrorResponse } from '../interfaces/error-response.interface';

/**
 * Descreve as recusas próprias da rota, uma por status, todas com o corpo de `ErrorResponse`. O que vale para
 * toda rota (corpo inválido, sessão ausente ou vencida, limite de requisições, falha interna) já está na
 * resposta `default` do documento e não precisa ser repetido.
 *
 * @example `@ApiErrors({ 404: 'Evento não encontrado.', 422: 'O evento não está aberto.' })`
 */
export function ApiErrors(descriptions: Record<number, string>): MethodDecorator & ClassDecorator {
  return applyDecorators(
    ...Object.entries(descriptions).map(([status, description]) =>
      ApiResponse({ status: Number(status), description, type: ErrorResponse }),
    ),
  );
}
