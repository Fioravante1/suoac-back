import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import request from 'supertest';
import { createHttpContractApp } from '../common/http-testing/create-http-contract-app';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { CircuitSignupService } from './circuit-signup.service';
import { PasswordResetService } from './password-reset.service';

class AuthenticatedUserGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ user?: Record<string, unknown> }>();
    req.user = { sub: 'user-1', extended: false, sid: 'session-1' };
    return true;
  }
}

describe('AuthController — contrato HTTP de erros', () => {
  let app: NestFastifyApplication;
  const authServiceMock = {
    login: jest.fn(),
    changePassword: jest.fn(),
  };

  beforeAll(async () => {
    app = await createHttpContractApp({
      controllers: [AuthController],
      providers: [
        { provide: APP_GUARD, useClass: AuthenticatedUserGuard },
        { provide: AuthService, useValue: authServiceMock },
        { provide: PasswordResetService, useValue: {} },
        { provide: CircuitSignupService, useValue: {} },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('deve retornar 400 com fields quando /auth/login recebe payload inválido', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'nao-e-email', password: '' })
      .expect(400);

    expect(response.body).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      fields: expect.arrayContaining([expect.objectContaining({ field: 'email' })]) as unknown,
    });
    expect(authServiceMock.login).not.toHaveBeenCalled();
  });

  it('deve preservar code e remainingAttempts no 401 de /auth/change-password', async () => {
    authServiceMock.changePassword.mockRejectedValueOnce(
      new UnauthorizedException({
        message: 'Senha atual incorreta',
        code: 'INVALID_CURRENT_PASSWORD',
        remainingAttempts: 2,
      }),
    );

    const response = await request(app.getHttpServer())
      .post('/auth/change-password')
      .send({ currentPassword: 'OldPassword1!', newPassword: 'NewPassword1!' })
      .expect(401);

    expect(response.body).toEqual({
      statusCode: 401,
      message: 'Senha atual incorreta',
      error: 'UnauthorizedException',
      code: 'INVALID_CURRENT_PASSWORD',
      remainingAttempts: 2,
    });
  });

  it('deve preservar code, lockedUntil e retryAfterSeconds no 429 de /auth/change-password', async () => {
    authServiceMock.changePassword.mockRejectedValueOnce(
      new HttpException(
        {
          message: 'Muitas tentativas incorretas. Aguarde antes de tentar novamente.',
          code: 'PASSWORD_CHANGE_LOCKED',
          lockedUntil: '2026-12-17T14:15:00.000Z',
          retryAfterSeconds: 900,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      ),
    );

    const response = await request(app.getHttpServer())
      .post('/auth/change-password')
      .send({ currentPassword: 'OldPassword1!', newPassword: 'NewPassword1!' })
      .expect(429);

    expect(response.body).toEqual({
      statusCode: 429,
      message: 'Muitas tentativas incorretas. Aguarde antes de tentar novamente.',
      error: 'HttpException',
      code: 'PASSWORD_CHANGE_LOCKED',
      lockedUntil: '2026-12-17T14:15:00.000Z',
      retryAfterSeconds: 900,
    });
  });

  it('deve preservar code e retryAfterSeconds e enviar Retry-After no 429 de /auth/login', async () => {
    authServiceMock.login.mockRejectedValueOnce(
      new HttpException(
        {
          message: 'Muitas tentativas de login. Aguarde antes de tentar novamente.',
          error: 'Too Many Requests',
          code: 'LOGIN_THROTTLED',
          retryAfterSeconds: 15,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      ),
    );

    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'coordenador@suoac.test', password: 'SenhaForte@123' })
      .expect(429)
      .expect('Retry-After', '15');

    expect(response.body).toEqual({
      statusCode: 429,
      message: 'Muitas tentativas de login. Aguarde antes de tentar novamente.',
      error: 'Too Many Requests',
      code: 'LOGIN_THROTTLED',
      retryAfterSeconds: 15,
    });
  });
});
