// Precisa vir antes do `AppModule`: dá valores descartáveis às variáveis que a aplicação exige ao carregar.
import '../http-testing/set-test-env';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from '../../app.module';
import { buildOpenApiDocument } from './openapi-document';

const OPENAPI_FILE = resolve('docs/openapi.json');

/**
 * Descreve a API sem `app.init()` nem `listen()`: nenhum gancho de inicialização roda, então não há
 * conexão com o banco, tarefa agendada nem porta aberta.
 */
async function renderDocument(): Promise<string> {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
    logger: ['error', 'warn'],
    abortOnError: false,
  });

  return `${JSON.stringify(buildOpenApiDocument(app), null, 2)}\n`;
}

async function readCurrent(): Promise<string | null> {
  try {
    return await readFile(OPENAPI_FILE, 'utf8');
  } catch {
    return null;
  }
}

/** Grava `docs/openapi.json`. Com `--check`, só confere, e termina com erro se ele estiver desatualizado. */
async function run(): Promise<void> {
  const rendered = await renderDocument();

  if (!process.argv.includes('--check')) {
    await writeFile(OPENAPI_FILE, rendered);
    process.stdout.write('docs/openapi.json gravado.\n');
    return;
  }

  if ((await readCurrent()) !== rendered) {
    process.stderr.write(
      'docs/openapi.json está desatualizado. Rode `npm run openapi:export` e inclua o arquivo no commit.\n',
    );
    process.exitCode = 1;
    return;
  }

  process.stdout.write('docs/openapi.json está em dia.\n');
}

run().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
