import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { ErrorResponse } from '../interfaces/error-response.interface';

/** Ordena as chaves do primeiro nível: a ordem dos módulos no código não muda o arquivo exportado. */
function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  // Comparação por código, e não por idioma: o resultado não depende da máquina.
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** O contrato da API: o que a tela do Swagger mostra e o que `npm run openapi:export` grava. */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('SUOAC API')
    .setDescription('API do Sistema Unificado de Ônibus para Assembleias de Circuito')
    .setVersion('0.1')
    .addBearerAuth()
    .addGlobalResponse({
      status: 'default',
      description: 'Erro. Fora os da rota: 400, 401, 403, 429 e 500.',
      type: ErrorResponse,
    })
    .build();
  const document = SwaggerModule.createDocument(app, config);

  return {
    ...document,
    paths: sortKeys(document.paths),
    components: { ...document.components, schemas: sortKeys(document.components?.schemas ?? {}) },
  };
}
