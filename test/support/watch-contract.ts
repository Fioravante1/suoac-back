import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { findResponseMismatches, readOpenApiContract } from '../../src/common/http-testing/openapi-contract';

function isJson(contentType: unknown): boolean {
  return typeof contentType === 'string' && contentType.startsWith('application/json');
}

/**
 * Compara com `docs/openapi.json` toda resposta JSON que passar pela aplicação, sem alterá-la: é o que garante que
 * o contrato de que o front gera os tipos descreve o que a API devolve. Chame antes do `app.init()`; a função
 * devolvida, chamada depois do `app.close()`, falha com a lista das diferenças.
 */
export function watchContract(app: NestFastifyApplication): () => void {
  const contract = readOpenApiContract();
  const mismatches = new Set<string>();

  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onSend', (request, reply, payload, done) => {
      const routePath = request.routeOptions.url;

      if (routePath && typeof payload === 'string' && isJson(reply.getHeader('content-type'))) {
        const exchange = { method: request.method, routePath, statusCode: reply.statusCode, body: JSON.parse(payload) };
        findResponseMismatches(contract, exchange).forEach((mismatch) => mismatches.add(mismatch));
      }

      done(null, payload);
    });

  return () => {
    if (mismatches.size > 0) {
      throw new Error(`Resposta diferente de docs/openapi.json:\n${[...mismatches].join('\n')}`);
    }
  };
}
