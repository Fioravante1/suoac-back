import { type HttpException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import type { PrismaClient as PrismaClientType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { LOGIN_THROTTLE } from './login-throttle.constants';
import { LoginThrottleService } from './login-throttle.service';

const EMAIL = 'joao@example.com';
const NOW = new Date('2026-12-30T15:00:00.000Z');

describe('LoginThrottleService', () => {
  let service: LoginThrottleService;
  let prismaMock: DeepMockProxy<PrismaClientType>;

  async function buildService(pepper: string | undefined): Promise<LoginThrottleService> {
    const module = await Test.createTestingModule({
      providers: [
        LoginThrottleService,
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: ConfigService, useValue: { get: (): string | undefined => pepper } },
      ],
    }).compile();

    return module.get(LoginThrottleService);
  }

  async function clearedKey(target: LoginThrottleService, email: string): Promise<unknown> {
    await target.clear(email);
    return prismaMock.loginThrottle.deleteMany.mock.lastCall?.[0]?.where?.keyHash;
  }

  async function captureRejection(failedAttempts: number, lastFailedAt: Date): Promise<HttpException> {
    prismaMock.$executeRaw.mockResolvedValue(0);
    prismaMock.loginThrottle.findUnique.mockResolvedValue({ keyHash: 'x', failedAttempts, lastFailedAt });

    return service.registerAttempt(EMAIL, NOW).then(
      () => {
        throw new Error('deveria ter recusado a tentativa');
      },
      (err: HttpException) => err,
    );
  }

  beforeEach(async () => {
    prismaMock = mockDeep<PrismaClientType>();
    prismaMock.loginThrottle.deleteMany.mockResolvedValue({ count: 0 });
    service = await buildService('pepper-de-teste-com-mais-de-32-caracteres');
  });

  it('deve falhar na subida sem PASSWORD_PEPPER', async () => {
    await expect(buildService(undefined)).rejects.toThrow('PASSWORD_PEPPER environment variable is not set');
  });

  it('deve identificar o e-mail no log por um trecho curto do HMAC, igual para qualquer grafia', () => {
    const key = service.logKeyFor(EMAIL);

    expect(key).toMatch(/^[0-9a-f]{12}$/);
    expect(service.logKeyFor(' JOAO@Example.com ')).toBe(key);
    expect(service.logKeyFor('maria@example.com')).not.toBe(key);
  });

  it('deve depender do segredo do ambiente, para a chave do log não ser conferível por tentativa', async () => {
    const other = await buildService('outro-pepper-de-teste-com-mais-de-32-caracteres');

    expect(other.logKeyFor(EMAIL)).not.toBe(service.logKeyFor(EMAIL));
  });

  it('deve manter a espera crescente e o teto menor que o tempo que zera a contagem', () => {
    const waits: readonly number[] = LOGIN_THROTTLE.WAIT_SECONDS_BY_FAILURE;

    expect(waits).toEqual([...waits].sort((a, b) => a - b));
    expect(Math.max(...waits) * 1000).toBeLessThan(LOGIN_THROTTLE.RESET_MS);
  });

  it('deve liberar a tentativa aceita pelo banco sem segunda consulta', async () => {
    prismaMock.$executeRaw.mockResolvedValue(1);

    await expect(service.registerAttempt(EMAIL, NOW)).resolves.toBeUndefined();
    expect(prismaMock.loginThrottle.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    [5, 15],
    [6, 30],
    [7, 60],
    [8, 120],
    [500, 120],
  ])('deve recusar depois de %i erros com espera de %i segundos', async (failedAttempts, seconds) => {
    const error = await captureRejection(failedAttempts, NOW);

    expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(error.getResponse()).toEqual({
      statusCode: 429,
      code: 'LOGIN_THROTTLED',
      message: 'Muitas tentativas de login. Aguarde antes de tentar novamente.',
      error: 'Too Many Requests',
      retryAfterSeconds: seconds,
    });
  });

  it('deve informar só o que resta da espera, arredondado para cima', async () => {
    const error = await captureRejection(8, new Date(NOW.getTime() - 60_500));

    expect(error.getResponse()).toMatchObject({ retryAfterSeconds: 60 });
  });

  it('deve pedir um segundo quando um login certo apagou a contagem no meio da recusa', async () => {
    prismaMock.$executeRaw.mockResolvedValue(0);
    prismaMock.loginThrottle.findUnique.mockResolvedValue(null);

    await expect(service.registerAttempt(EMAIL, NOW)).rejects.toMatchObject({ response: { retryAfterSeconds: 1 } });
  });

  it('deve guardar um hash com chave no lugar do e-mail, igual para variações de caixa e espaço', async () => {
    const keyHash = await clearedKey(service, EMAIL);
    const otherService = await buildService('outro-pepper-de-teste-com-mais-de-32-caracteres');

    expect(keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await clearedKey(service, '  JOAO@Example.com ')).toBe(keyHash);
    expect(await clearedKey(service, 'maria@example.com')).not.toBe(keyHash);
    expect(await clearedKey(otherService, EMAIL)).not.toBe(keyHash);
  });

  it('deve purgar só as contagens que já não valem', async () => {
    await service.purgeStale(NOW);

    expect(prismaMock.loginThrottle.deleteMany).toHaveBeenCalledWith({
      where: { lastFailedAt: { lte: new Date(NOW.getTime() - LOGIN_THROTTLE.RESET_MS) } },
    });
  });

  it('nao deve deixar a falha da purga escapar do job', async () => {
    prismaMock.loginThrottle.deleteMany.mockRejectedValue(new Error('banco fora'));

    await expect(service.handlePurgeCron()).resolves.toBeUndefined();
  });
});
