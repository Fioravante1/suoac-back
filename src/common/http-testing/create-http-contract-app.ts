import { type ModuleMetadata, ValidationPipe } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import { validationExceptionFactory } from '../validation/validation-exception.factory';

/**
 * Monta uma aplicação NestJS + Fastify mínima com o pipeline HTTP real da API
 * (`AllExceptionsFilter` e `ValidationPipe` com `validationExceptionFactory`),
 * sem subir banco de dados, para verificar o contrato HTTP de erros dentro do
 * `npm run check`.
 */
export async function createHttpContractApp(metadata: ModuleMetadata): Promise<NestFastifyApplication> {
  const providers = [...(metadata.providers ?? []), { provide: APP_FILTER, useClass: AllExceptionsFilter }];

  const moduleRef = await Test.createTestingModule({
    ...metadata,
    providers,
  }).compile();

  const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: validationExceptionFactory,
    }),
  );

  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  return app;
}
