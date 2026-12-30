import { ValidationPipe } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';
import { EmailSender } from '../../src/common/email/email-sender';
import type { EmailMessage } from '../../src/common/email/interfaces/email-message.interface';
import { HashingService } from '../../src/common/hashing/hashing.service';
import { validationExceptionFactory } from '../../src/common/validation/validation-exception.factory';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { watchContract } from './watch-contract';

export class InMemoryEmailSender extends EmailSender {
  readonly messages: EmailMessage[] = [];
  private waiters: Array<() => void> = [];

  send(message: EmailMessage): Promise<void> {
    this.messages.push(message);
    const pending = this.waiters;
    this.waiters = [];
    pending.forEach((resolve) => resolve());
    return Promise.resolve();
  }

  clear(): void {
    this.messages.length = 0;
  }

  /**
   * Alguns fluxos (como recuperação de senha) disparam o envio fora do request
   * com `void deliver(...)`. Espera até que `expectedCount` e-mails cheguem.
   */
  waitForCount(expectedCount: number, timeoutMs = 3000): Promise<void> {
    if (this.messages.length >= expectedCount) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const check = (): void => {
        if (this.messages.length < expectedCount) {
          this.waiters.push(check);
          return;
        }
        clearTimeout(timer);
        resolve();
      };

      const timer = setTimeout(() => {
        reject(new Error(`Timeout aguardando ${expectedCount} e-mail(s); recebidos ${this.messages.length}.`));
      }, timeoutMs);

      this.waiters.push(check);
    });
  }
}

export interface TestAppContext {
  app: NestFastifyApplication;
  prisma: PrismaClient;
  hashing: HashingService;
  emails: InMemoryEmailSender;
  close: () => Promise<void>;
}

/**
 * Monta o `AppModule` real com Fastify, pipes globais e banco de teste, substituindo
 * apenas o `EmailSender` por um capturador em memória.
 */
export async function createTestApp(): Promise<TestAppContext> {
  const emails = new InMemoryEmailSender();

  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(EmailSender)
    .useValue(emails)
    .compile();

  const app = moduleFixture.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: validationExceptionFactory,
    }),
  );

  const expectContractRespected = watchContract(app);

  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  const prisma = app.get(PrismaService).client;
  const hashing = app.get(HashingService);

  return {
    app,
    prisma,
    hashing,
    emails,
    close: async () => {
      await app.close();
      expectContractRespected();
    },
  };
}
