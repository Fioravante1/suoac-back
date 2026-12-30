import { STATUS_CODES } from 'node:http';
import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PASSENGER_IMPORT_INVALID_ROWS_CODE } from '../../passenger-imports/passenger-import.constants';
import type { ErrorResponse } from '../interfaces/error-response.interface';
import type { FastifyReply } from 'fastify';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInvalidRow(value: unknown): value is { line: number; status: string } {
  return isPlainObject(value) && typeof value['line'] === 'number' && typeof value['status'] === 'string';
}

/** Só `line` e `status` saem na resposta: a linha da planilha tem nome e RG. */
function projectInvalidRows(rows: unknown[]): { line: number; status: string }[] {
  return rows.filter(isInvalidRow).map(({ line, status }) => ({ line, status }));
}

const TOO_MANY_REQUESTS_MESSAGE = 'Muitas requisições em pouco tempo. Aguarde um instante e tente novamente.';

/**
 * Erro que já traz o próprio status 4xx em `statusCode`, como os do Fastify e dos plugins
 * dele: o `@fastify/rate-limit` lança um `Error` comum com `statusCode: 429`. Só os 4xx são
 * aceitos; um 5xx segue genérico, para não expor detalhe interno.
 */
function isClientErrorWithStatus(exception: unknown): exception is Error & { statusCode: number } {
  if (!(exception instanceof Error)) {
    return false;
  }

  const { statusCode } = exception as { statusCode?: unknown };

  return typeof statusCode === 'number' && Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 500;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();

    const { statusCode, body } = this.resolveException(exception);

    if (statusCode >= 500) {
      this.logger.error(exception instanceof Error ? exception.stack : exception, 'Erro interno do servidor');
    }

    if (body.retryAfterSeconds !== undefined) {
      void reply.header('Retry-After', String(body.retryAfterSeconds));
    }

    void reply.status(statusCode).send(body);
  }

  private resolveException(exception: unknown): { statusCode: number; body: ErrorResponse } {
    if (exception instanceof HttpException) {
      return this.handleHttpException(exception);
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      return this.handlePrismaKnownError(exception);
    }

    if (exception instanceof Prisma.PrismaClientValidationError) {
      return {
        statusCode: 400,
        body: { statusCode: 400, message: 'Dados inválidos na requisição', error: 'Bad Request' },
      };
    }

    if (isClientErrorWithStatus(exception)) {
      return this.handleClientErrorWithStatus(exception);
    }

    return {
      statusCode: 500,
      body: { statusCode: 500, message: 'Erro interno do servidor', error: 'Internal Server Error' },
    };
  }

  /**
   * Erros 4xx que chegam fora da hierarquia do Nest, vindos do Fastify e dos plugins dele.
   * Sem este caminho, a requisição barrada pelo limite (`@fastify/rate-limit`) respondia
   * 500 "Erro interno do servidor" em vez de 429. A mensagem do plugin vem em inglês e
   * chega ao usuário, então o 429 ganha texto próprio.
   */
  private handleClientErrorWithStatus(exception: Error & { statusCode: number }): {
    statusCode: number;
    body: ErrorResponse;
  } {
    const status = exception.statusCode;
    const message = status === 429 ? TOO_MANY_REQUESTS_MESSAGE : exception.message;

    return {
      statusCode: status,
      body: { statusCode: status, message, error: STATUS_CODES[status] ?? 'Client Error' },
    };
  }

  private handleHttpException(exception: HttpException): { statusCode: number; body: ErrorResponse } {
    const status = exception.getStatus();
    const response = exception.getResponse();

    if (typeof response === 'string') {
      return {
        statusCode: status,
        body: { statusCode: status, message: response, error: exception.name },
      };
    }

    const res = response as Record<string, unknown>;
    const field = res['field'];
    const code = res['code'];
    const fields = res['fields'];
    const invitation = res['invitation'];
    const remainingAttempts = res['remainingAttempts'];
    const lockedUntil = res['lockedUntil'];
    const retryAfterSeconds = res['retryAfterSeconds'];
    const invalidRows = res['invalidRows'];

    return {
      statusCode: status,
      body: {
        statusCode: status,
        message: (res['message'] as string | string[]) ?? exception.message,
        error: (res['error'] as string) ?? exception.name,
        // Repassados por nome, não por espalhamento do objeto: o corpo de erro é
        // contrato público, e `...res` deixaria qualquer campo que um service
        // colocasse na exceção vazar para a resposta sem ninguém decidir isso.
        ...(typeof field === 'string' && { field }),
        ...(typeof code === 'string' && { code }),
        ...(isPlainObject(invitation) && { invitation }),
        ...(Array.isArray(fields) && { fields: fields as { field: string; message: string }[] }),
        ...(typeof remainingAttempts === 'number' && { remainingAttempts }),
        ...(typeof lockedUntil === 'string' && { lockedUntil }),
        ...(typeof retryAfterSeconds === 'number' && { retryAfterSeconds }),
        ...(code === PASSENGER_IMPORT_INVALID_ROWS_CODE &&
          Array.isArray(invalidRows) && { invalidRows: projectInvalidRows(invalidRows) }),
      },
    };
  }

  /**
   * Nome do campo duplicado num `P2002`.
   *
   * **Sob Prisma 7 com `@prisma/adapter-pg` não existe `meta.target`.** O que o
   * erro traz é `meta.driverAdapterError.cause.constraint.fields`; verificado
   * contra o banco. Enquanto só `target` era lido, toda violação de unicidade
   * respondia com o literal `"Registro duplicado no campo: campo"`, porque o
   * `?? 'campo'` sempre caía — e o teste desta classe passava por usar um mock
   * com a forma que o adapter não produz.
   *
   * `meta.target` continua sendo lido depois: é a forma emitida sem driver
   * adapter, e a que volta se o adapter for trocado.
   */
  private resolveUniqueTarget(exception: Prisma.PrismaClientKnownRequestError): string {
    const meta = exception.meta as
      | { target?: unknown; driverAdapterError?: { cause?: { constraint?: { fields?: unknown } } } }
      | undefined;

    const adapterFields = meta?.driverAdapterError?.cause?.constraint?.fields;

    if (Array.isArray(adapterFields) && adapterFields.length > 0) {
      return adapterFields.map((item) => String(item)).join(', ');
    }

    const target = meta?.target;

    if (Array.isArray(target) && target.length > 0) {
      return target.map((item) => String(item)).join(', ');
    }

    return typeof target === 'string' && target.length > 0 ? target : 'campo';
  }

  private handlePrismaKnownError(exception: Prisma.PrismaClientKnownRequestError): {
    statusCode: number;
    body: ErrorResponse;
  } {
    switch (exception.code) {
      case 'P2002': {
        const target = this.resolveUniqueTarget(exception);
        this.logger.warn(`Registro duplicado: ${target}`);
        return {
          statusCode: 409,
          body: { statusCode: 409, message: `Registro duplicado no campo: ${target}`, error: 'Conflict' },
        };
      }
      case 'P2003': {
        this.logger.warn('Referência a registro inexistente');
        return {
          statusCode: 409,
          body: { statusCode: 409, message: 'Referência a registro inexistente', error: 'Conflict' },
        };
      }
      case 'P2025': {
        this.logger.warn('Registro não encontrado');
        return {
          statusCode: 404,
          body: { statusCode: 404, message: 'Registro não encontrado', error: 'Not Found' },
        };
      }
      default:
        return {
          statusCode: 500,
          body: { statusCode: 500, message: 'Erro interno do servidor', error: 'Internal Server Error' },
        };
    }
  }
}
