import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { READINESS_TIMEOUT_MS, ReadinessService } from './readiness.service';

describe('ReadinessService', () => {
  const queryRaw = jest.fn<Promise<unknown>, unknown[]>();
  let service: ReadinessService;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    queryRaw.mockReset();
    service = new ReadinessService({ client: { $queryRaw: queryRaw } } as unknown as PrismaService);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('deve passar quando o banco responde, sem deixar temporizador ativo', async () => {
    queryRaw.mockResolvedValue([]);

    await expect(service.assertReady()).resolves.toBeUndefined();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('deve lançar ServiceUnavailableException quando a consulta falha', async () => {
    queryRaw.mockRejectedValue(new Error('falha interna'));

    await expect(service.assertReady()).rejects.toThrow(ServiceUnavailableException);
  });

  it('deve desistir no tempo limite e consultar de novo na chamada seguinte', async () => {
    queryRaw.mockReturnValueOnce(new Promise(() => undefined)).mockResolvedValueOnce([]);

    const expectation = expect(service.assertReady()).rejects.toThrow(ServiceUnavailableException);
    await jest.advanceTimersByTimeAsync(READINESS_TIMEOUT_MS);
    await expectation;

    await expect(service.assertReady()).resolves.toBeUndefined();
  });

  it('deve dividir uma única consulta entre chamadas simultâneas', async () => {
    queryRaw.mockResolvedValue([]);

    await Promise.all([service.assertReady(), service.assertReady(), service.assertReady()]);

    expect(queryRaw).toHaveBeenCalledTimes(1);
  });
});
