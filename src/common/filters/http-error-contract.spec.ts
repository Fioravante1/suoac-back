import {
  Body,
  type CanActivate,
  ConflictException,
  Controller,
  type ExecutionContext,
  ForbiddenException,
  Get,
  GoneException,
  HttpException,
  HttpStatus,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { IsEmail, IsString, MinLength } from 'class-validator';
import request from 'supertest';
import { createHttpContractApp } from '../http-testing/create-http-contract-app';

class SamplePayloadDto {
  @IsEmail({}, { message: 'Informe um e-mail válido' })
  email!: string;

  @IsString({ message: 'Informe a senha' })
  @MinLength(8, { message: 'A senha deve ter pelo menos 8 caracteres' })
  password!: string;
}

class AlwaysDenyGuard implements CanActivate {
  canActivate(_context: ExecutionContext): boolean {
    throw new ForbiddenException({
      message: 'Acesso negado a este circuito',
      code: 'CIRCUIT_FORBIDDEN',
    });
  }
}

@Controller('contract-probe')
class ContractProbeController {
  @Post('validate')
  validate(@Body() dto: SamplePayloadDto): { ok: true; email: string } {
    return { ok: true, email: dto.email };
  }

  @Get('guarded')
  @UseGuards(AlwaysDenyGuard)
  guarded(): { ok: true } {
    return { ok: true };
  }

  @Get('conflict-fields')
  conflictFields(): never {
    throw new ConflictException({
      message: 'Conflito de cadastro',
      field: 'circuit.name',
      fields: [
        { field: 'circuit.name', message: 'Circuito já cadastrado' },
        { field: 'coordinator.email', message: 'E-mail já cadastrado' },
      ],
    });
  }

  @Get('expired-invitation')
  expiredInvitation(): never {
    throw new GoneException({
      message: 'Convite expirado',
      code: 'INVITATION_EXPIRED',
      invitation: {
        email: 'convidado@suoac.org',
        congregationName: 'Central',
      },
    });
  }

  @Get('invalid-current-password')
  invalidCurrentPassword(): never {
    throw new UnauthorizedException({
      message: 'Senha atual incorreta',
      code: 'INVALID_CURRENT_PASSWORD',
      remainingAttempts: 3,
    });
  }

  @Get('locked')
  locked(): never {
    throw new HttpException(
      {
        message: 'Muitas tentativas incorretas',
        code: 'PASSWORD_CHANGE_LOCKED',
        lockedUntil: '2026-12-17T14:00:00.000Z',
        retryAfterSeconds: 840,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  @Get('internal-crash')
  internalCrash(): never {
    throw new Error('detalhe sensivel do banco');
  }
}

describe('Contrato HTTP de erros (pipeline real NestJS + Fastify)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    app = await createHttpContractApp({
      controllers: [ContractProbeController],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('deve retornar 400 com fields estruturados quando o ValidationPipe rejeita o DTO', async () => {
    const response = await request(app.getHttpServer())
      .post('/contract-probe/validate')
      .send({ email: 'invalido', password: '123', extraField: 'nao-permitido' })
      .expect(400);

    expect(response.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      fields: expect.arrayContaining([
        { field: 'email', message: 'Informe um e-mail válido' },
        { field: 'password', message: 'A senha deve ter pelo menos 8 caracteres' },
      ]) as unknown,
    });
  });

  it('deve preservar status 403 e code quando um guard barra a requisição', async () => {
    const response = await request(app.getHttpServer()).get('/contract-probe/guarded').expect(403);

    expect(response.body).toEqual({
      statusCode: 403,
      message: 'Acesso negado a este circuito',
      error: 'ForbiddenException',
      code: 'CIRCUIT_FORBIDDEN',
    });
  });

  it('deve preservar field e fields em respostas 409 de conflito', async () => {
    const response = await request(app.getHttpServer()).get('/contract-probe/conflict-fields').expect(409);

    expect(response.body).toEqual({
      statusCode: 409,
      message: 'Conflito de cadastro',
      error: 'ConflictException',
      field: 'circuit.name',
      fields: [
        { field: 'circuit.name', message: 'Circuito já cadastrado' },
        { field: 'coordinator.email', message: 'E-mail já cadastrado' },
      ],
    });
  });

  it('deve preservar code e invitation em respostas 410 de convite expirado', async () => {
    const response = await request(app.getHttpServer()).get('/contract-probe/expired-invitation').expect(410);

    expect(response.body).toEqual({
      statusCode: 410,
      message: 'Convite expirado',
      error: 'GoneException',
      code: 'INVITATION_EXPIRED',
      invitation: {
        email: 'convidado@suoac.org',
        congregationName: 'Central',
      },
    });
  });

  it('deve preservar code e remainingAttempts em respostas 401', async () => {
    const response = await request(app.getHttpServer()).get('/contract-probe/invalid-current-password').expect(401);

    expect(response.body).toEqual({
      statusCode: 401,
      message: 'Senha atual incorreta',
      error: 'UnauthorizedException',
      code: 'INVALID_CURRENT_PASSWORD',
      remainingAttempts: 3,
    });
  });

  it('deve preservar code, lockedUntil e retryAfterSeconds em respostas 429', async () => {
    const response = await request(app.getHttpServer()).get('/contract-probe/locked').expect(429);

    expect(response.body).toEqual({
      statusCode: 429,
      message: 'Muitas tentativas incorretas',
      error: 'HttpException',
      code: 'PASSWORD_CHANGE_LOCKED',
      lockedUntil: '2026-12-17T14:00:00.000Z',
      retryAfterSeconds: 840,
    });
  });

  it('deve mascarar erros internos não tratados como 500 genérico', async () => {
    const response = await request(app.getHttpServer()).get('/contract-probe/internal-crash').expect(500);

    expect(response.body).toEqual({
      statusCode: 500,
      message: 'Erro interno do servidor',
      error: 'Internal Server Error',
    });
  });
});
