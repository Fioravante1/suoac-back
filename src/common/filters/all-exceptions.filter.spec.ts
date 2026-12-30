import {
  BadRequestException,
  ConflictException,
  GoneException,
  HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { AllExceptionsFilter } from './all-exceptions.filter';

// ── Helpers ──────────────────────────────────────────────────────
interface MockReply {
  header: jest.Mock;
  status: jest.Mock;
  send: jest.Mock;
}

function buildHostMock(): { host: { switchToHttp: () => { getResponse: () => MockReply } }; reply: MockReply } {
  const reply: MockReply = {
    header: jest.fn().mockReturnThis(),
    status: jest.fn().mockReturnThis(),
    send: jest.fn().mockReturnThis(),
  };

  const host = {
    switchToHttp: () => ({
      getResponse: () => reply,
    }),
  };

  return { host, reply };
}

function catchException(filter: AllExceptionsFilter, exception: unknown): { reply: MockReply } {
  const { host, reply } = buildHostMock();
  filter.catch(exception, host as never);
  return { reply };
}

function expectResponse(reply: MockReply, statusCode: number, body: Record<string, unknown>): void {
  expect(reply.status).toHaveBeenCalledWith(statusCode);
  expect(reply.send).toHaveBeenCalledWith(expect.objectContaining(body));
}

// ── Test Suite ───────────────────────────────────────────────────
describe('AllExceptionsFilter', () => {
  let filter: AllExceptionsFilter;

  beforeEach(() => {
    filter = new AllExceptionsFilter();
    jest.spyOn(filter['logger'], 'error').mockImplementation(() => undefined);
    jest.spyOn(filter['logger'], 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ── HttpException ──────────────────────────────────────────────
  describe('HttpException', () => {
    it('deve preservar NotFoundException (404)', () => {
      const exception = new NotFoundException('Evento não encontrado');
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 404, { statusCode: 404, message: 'Evento não encontrado', error: 'Not Found' });
    });

    it('deve preservar ConflictException (409)', () => {
      const exception = new ConflictException('Email já existe');
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 409, { statusCode: 409, message: 'Email já existe', error: 'Conflict' });
    });

    it('deve repassar o código de erro quando o service o informa', () => {
      // Os estados do convite (SUC-36) respondem com status próprios, e o front
      // os distingue por este código, não pelo texto da mensagem.
      const exception = new ConflictException({
        statusCode: 409,
        message: 'Este convite já foi utilizado.',
        error: 'Conflict',
        code: 'INVITATION_USED',
      });
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 409, { code: 'INVITATION_USED' });
    });

    it('deve repassar o contexto do convite expirado quando o service o informa', () => {
      const invitation = { email: 'maria@example.com', invitedBy: 'João Silva' };
      const exception = new GoneException({
        statusCode: 410,
        message: 'Este convite expirou.',
        error: 'Gone',
        code: 'INVITATION_EXPIRED',
        invitation,
      });
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 410, { code: 'INVITATION_EXPIRED', invitation });
    });

    it('nao deve repassar contexto do convite que não seja um objeto', () => {
      const exception = new GoneException({ statusCode: 410, message: 'x', error: 'Gone', invitation: 'texto' });
      const { reply } = catchException(filter, exception);
      expect(reply.send).toHaveBeenCalledWith(expect.not.objectContaining({ invitation: expect.anything() }));
    });

    it('nao deve repassar campos arbitrários do corpo da exceção', () => {
      const exception = new ConflictException({
        statusCode: 409,
        message: 'x',
        error: 'Conflict',
        internal: 'segredo',
      });
      const { reply } = catchException(filter, exception);
      expect(reply.send).toHaveBeenCalledWith(expect.not.objectContaining({ internal: 'segredo' }));
    });

    it('deve repassar o campo que causou o erro quando o service o informa', () => {
      // O autocadastro (SUC-37) tem três conflitos diferentes respondendo 409, e
      // a tela só sabe onde pintar o erro por este campo.
      const exception = new ConflictException({
        statusCode: 409,
        message: 'Este circuito ja esta em uso',
        error: 'Conflict',
        field: 'circuit.name',
      });

      const { reply } = catchException(filter, exception);

      expectResponse(reply, 409, { field: 'circuit.name' });
    });

    it('deve repassar a lista de campos em conflito', () => {
      // O autocadastro reporta todos os conflitos de unicidade de uma vez, para
      // o usuário corrigir tudo num envio só.
      const exception = new ConflictException({
        statusCode: 409,
        message: 'Existem campos em conflito',
        error: 'Conflict',
        field: 'circuit.name',
        fields: [
          { field: 'circuit.name', message: 'Este circuito ja esta em uso' },
          { field: 'coordinator.email', message: 'Este e-mail ja esta em uso' },
        ],
      });

      const { reply } = catchException(filter, exception);

      expectResponse(reply, 409, {
        field: 'circuit.name',
        fields: [
          { field: 'circuit.name', message: 'Este circuito ja esta em uso' },
          { field: 'coordinator.email', message: 'Este e-mail ja esta em uso' },
        ],
      });
    });

    it('nao deve inventar o campo quando a excecao nao o traz', () => {
      const exception = new ConflictException('Email já existe');

      const { reply } = catchException(filter, exception);

      expect(reply.send).toHaveBeenCalledWith(expect.not.objectContaining({ field: expect.anything() }));
    });

    it('deve repassar tentativas restantes, fim do bloqueio e tempo de espera da troca de senha', () => {
      const exception = new HttpException(
        {
          statusCode: 429,
          code: 'PASSWORD_CHANGE_LOCKED',
          message: 'Muitas tentativas incorretas.',
          error: 'Too Many Requests',
          lockedUntil: '2026-12-01T15:10:00.000Z',
          retryAfterSeconds: 600,
          remainingAttempts: 0,
        },
        429,
      );

      const { reply } = catchException(filter, exception);

      expect(reply.send).toHaveBeenCalledWith(
        expect.objectContaining({
          lockedUntil: '2026-12-01T15:10:00.000Z',
          retryAfterSeconds: 600,
          remainingAttempts: 0,
        }),
      );
      expect(reply.header).toHaveBeenCalledWith('Retry-After', '600');
    });

    it('deve repassar só linha e situação das linhas recusadas da importação de passageiros', () => {
      const code = 'PASSENGER_IMPORT_INVALID_ROWS';
      const invalidRows = [{ line: 3, status: 'INVALID_RG', name: 'Ana Lima', rg: '123456789' }, 'texto', { line: 4 }];
      const { reply } = catchException(
        filter,
        new HttpException({ statusCode: 422, message: 'x', error: 'Unprocessable Entity', code, invalidRows }, 422),
      );

      expect(reply.send).toHaveBeenCalledWith({
        statusCode: 422,
        message: 'x',
        error: 'Unprocessable Entity',
        code,
        invalidRows: [{ line: 3, status: 'INVALID_RG' }],
      });
    });

    it.each([[undefined], ['OUTRO_CODIGO']])('não deve repassar invalidRows com o código %s', (code) => {
      const invalidRows = [{ line: 3, status: 'INVALID_RG' }];
      const { reply } = catchException(
        filter,
        new HttpException({ statusCode: 422, message: 'x', code, invalidRows }, 422),
      );

      expect(reply.send).toHaveBeenCalledWith(expect.not.objectContaining({ invalidRows }));
    });

    it('nao deve repassar tentativas restantes, bloqueio ou espera com tipo inesperado', () => {
      const exception = new ConflictException({
        statusCode: 409,
        message: 'x',
        error: 'Conflict',
        remainingAttempts: '4',
        lockedUntil: 123,
        retryAfterSeconds: '600',
      });

      const { reply } = catchException(filter, exception);

      expect(reply.send).toHaveBeenCalledWith(expect.not.objectContaining({ remainingAttempts: expect.anything() }));
      expect(reply.send).toHaveBeenCalledWith(expect.not.objectContaining({ lockedUntil: expect.anything() }));
      expect(reply.send).toHaveBeenCalledWith(expect.not.objectContaining({ retryAfterSeconds: expect.anything() }));
      expect(reply.header).not.toHaveBeenCalled();
    });

    it('nao deve deixar campos nao previstos vazarem para a resposta', () => {
      // O corpo de erro é contrato público: repassar o objeto inteiro faria
      // qualquer coisa anexada à exceção virar resposta sem ninguém decidir.
      const exception = new ConflictException({
        statusCode: 409,
        message: 'Conflito',
        error: 'Conflict',
        field: 'circuit.name',
        internalQuery: 'SELECT * FROM circuits',
      });

      const { reply } = catchException(filter, exception);

      expect(reply.send).toHaveBeenCalledWith(expect.not.objectContaining({ internalQuery: expect.anything() }));
    });

    it('deve preservar BadRequestException com array de mensagens do ValidationPipe', () => {
      const messages = ['name must be a string', 'city should not be empty'];
      const exception = new BadRequestException({ statusCode: 400, message: messages, error: 'Bad Request' });
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 400, { statusCode: 400, message: messages, error: 'Bad Request' });
    });

    it('deve repassar os caminhos dos campos recusados pelo ValidationPipe', () => {
      // Forma montada pela `validationExceptionFactory` (SUC-61): frase inteira em
      // `message` e caminho completo em `fields`.
      const fields = [{ field: 'coordinator.password', message: 'A senha deve conter um símbolo' }];
      const exception = new BadRequestException({
        statusCode: 400,
        message: ['A senha deve conter um símbolo'],
        error: 'Bad Request',
        fields,
      });

      const { reply } = catchException(filter, exception);

      expectResponse(reply, 400, { message: ['A senha deve conter um símbolo'], fields });
    });

    it('deve preservar UnprocessableEntityException (422)', () => {
      const exception = new UnprocessableEntityException('Evento já finalizado');
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 422, { statusCode: 422, message: 'Evento já finalizado' });
    });

    it('deve tratar HttpException com response string', () => {
      const exception = new HttpException('I am a teapot', 418);
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 418, { statusCode: 418, message: 'I am a teapot' });
    });
  });

  // ── Prisma.PrismaClientKnownRequestError ──────────────────────────────
  describe('Prisma.PrismaClientKnownRequestError', () => {
    /**
     * Forma real do `P2002` sob Prisma 7 com `@prisma/adapter-pg`, verificada
     * contra o banco: **não há `meta.target`**, e o campo violado vem de
     * `meta.driverAdapterError.cause.constraint.fields`.
     */
    it('deve mapear P2002 do driver adapter para 409 com o campo duplicado', () => {
      const exception = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '7.0.0',
        meta: {
          modelName: 'User',
          driverAdapterError: {
            name: 'DriverAdapterError',
            cause: { kind: 'UniqueConstraintViolation', constraint: { fields: ['email'] } },
          },
        },
      });
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 409, {
        statusCode: 409,
        message: 'Registro duplicado no campo: email',
        error: 'Conflict',
      });
    });

    it('deve cair no literal "campo" so quando o erro nao diz qual foi', () => {
      // Era o que acontecia em **todo** P2002 antes da correção: só `meta.target`
      // era lido, e o adapter não o emite.
      const exception = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '7.0.0',
        meta: { modelName: 'User' },
      });
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 409, { message: 'Registro duplicado no campo: campo' });
    });

    it('deve mapear P2002 na forma antiga, sem driver adapter', () => {
      const exception = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '7.0.0',
        meta: { target: ['email'] },
      });
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 409, {
        statusCode: 409,
        message: 'Registro duplicado no campo: email',
        error: 'Conflict',
      });
    });

    it('deve mapear P2003 para 409 Conflict', () => {
      const exception = new Prisma.PrismaClientKnownRequestError('Foreign key constraint failed', {
        code: 'P2003',
        clientVersion: '7.0.0',
      });
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 409, {
        statusCode: 409,
        message: 'Referência a registro inexistente',
        error: 'Conflict',
      });
    });

    it('deve mapear P2025 para 404 Not Found', () => {
      const exception = new Prisma.PrismaClientKnownRequestError('Record not found', {
        code: 'P2025',
        clientVersion: '7.0.0',
      });
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 404, {
        statusCode: 404,
        message: 'Registro não encontrado',
        error: 'Not Found',
      });
    });

    it('deve mapear código Prisma desconhecido para 500', () => {
      const exception = new Prisma.PrismaClientKnownRequestError('Unknown error', {
        code: 'P9999',
        clientVersion: '7.0.0',
      });
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 500, {
        statusCode: 500,
        message: 'Erro interno do servidor',
        error: 'Internal Server Error',
      });
    });
  });

  // ── Prisma.PrismaClientValidationError ────────────────────────────────
  describe('Prisma.PrismaClientValidationError', () => {
    it('deve mapear para 400 Bad Request', () => {
      const exception = new Prisma.PrismaClientValidationError('Invalid argument', { clientVersion: '7.0.0' });
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 400, {
        statusCode: 400,
        message: 'Dados inválidos na requisição',
        error: 'Bad Request',
      });
    });
  });

  // ── Erro com status 4xx próprio (Fastify e plugins) ──────────────
  describe('Erro com status 4xx próprio', () => {
    function buildStatusError(message: string, statusCode: unknown): Error {
      return Object.assign(new Error(message), { statusCode });
    }

    it('deve responder 429 ao limite do @fastify/rate-limit, com mensagem em português', () => {
      const { reply } = catchException(filter, buildStatusError('Rate limit exceeded, retry in 1 minute', 429));

      expectResponse(reply, 429, {
        statusCode: 429,
        message: 'Muitas requisições em pouco tempo. Aguarde um instante e tente novamente.',
        error: 'Too Many Requests',
      });
      expect(filter['logger'].error).not.toHaveBeenCalled();
    });

    it('deve repassar outro 4xx do Fastify com a mensagem original', () => {
      const { reply } = catchException(filter, buildStatusError('Body is not valid JSON', 400));

      expectResponse(reply, 400, { statusCode: 400, message: 'Body is not valid JSON', error: 'Bad Request' });
    });

    it('deve manter 500 genérico quando o status próprio é 5xx', () => {
      const { reply } = catchException(filter, buildStatusError('upstream indisponível', 503));

      expectResponse(reply, 500, {
        statusCode: 500,
        message: 'Erro interno do servidor',
        error: 'Internal Server Error',
      });
    });

    it('deve ignorar status que não é número inteiro', () => {
      const { reply } = catchException(filter, buildStatusError('status em texto', '429'));

      expectResponse(reply, 500, {
        statusCode: 500,
        message: 'Erro interno do servidor',
        error: 'Internal Server Error',
      });
    });
  });

  // ── Erro desconhecido ──────────────────────────────────────────
  describe('Erro desconhecido', () => {
    it('deve retornar 500 sem expor stacktrace', () => {
      const exception = new Error('algo inesperado aconteceu');
      const { reply } = catchException(filter, exception);
      expectResponse(reply, 500, {
        statusCode: 500,
        message: 'Erro interno do servidor',
        error: 'Internal Server Error',
      });
    });

    it('deve chamar logger.error para erros 500', () => {
      const exception = new Error('internal failure');
      catchException(filter, exception);
      expect(filter['logger'].error).toHaveBeenCalled();
    });

    it('deve tratar exceção não-Error (string, number, etc.)', () => {
      const { reply } = catchException(filter, 'string error');
      expectResponse(reply, 500, {
        statusCode: 500,
        message: 'Erro interno do servidor',
        error: 'Internal Server Error',
      });
    });
  });

  // ── Formato de resposta ────────────────────────────────────────
  describe('Formato de resposta', () => {
    it('deve sempre retornar objeto com statusCode, message e error', () => {
      const exception = new NotFoundException('Recurso não encontrado');
      const { reply } = catchException(filter, exception);
      expect(reply.send).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: expect.any(Number) as number,
          message: expect.anything() as string,
          error: expect.any(String) as string,
        }),
      );
    });
  });
});
