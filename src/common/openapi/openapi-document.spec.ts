import { Controller, Get, type INestApplication } from '@nestjs/common';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { ApiErrors } from './api-errors.decorator';
import { buildOpenApiDocument } from './openapi-document';

@Controller('zebras')
class ZebrasController {
  @Get()
  @ApiErrors({ 404: 'Zebra não encontrada.' })
  find(): void {}
}

@Controller('abelhas')
class BeesController {
  @Get()
  find(): void {}
}

const ERROR_CONTENT = { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } };

describe('buildOpenApiDocument', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [ZebrasController, BeesController] }).compile();
    app = moduleRef.createNestApplication(new FastifyAdapter());
  });

  it('ordena rotas e schemas, qualquer que seja a ordem dos controllers', () => {
    const { paths, components } = buildOpenApiDocument(app);
    const schemas = Object.keys(components?.schemas ?? {});

    expect(Object.keys(paths)).toEqual(['/abelhas', '/zebras']);
    expect(schemas).toEqual([...schemas].sort());
  });

  it('gera o mesmo texto em chamadas seguidas', () => {
    expect(JSON.stringify(buildOpenApiDocument(app))).toBe(JSON.stringify(buildOpenApiDocument(app)));
  });

  it('descreve o corpo de erro em toda rota e nas recusas próprias de cada uma', () => {
    const { paths } = buildOpenApiDocument(app);

    expect(paths['/abelhas']?.get?.responses).toEqual(
      expect.objectContaining({ default: expect.objectContaining({ content: ERROR_CONTENT }) as unknown }),
    );
    expect(paths['/zebras']?.get?.responses).toEqual(
      expect.objectContaining({ 404: { description: 'Zebra não encontrada.', content: ERROR_CONTENT } }),
    );
  });
});
