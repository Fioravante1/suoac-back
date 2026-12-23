import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import request from 'supertest';
import { createHttpContractApp } from '../http-testing/create-http-contract-app';
import { NullCharacterPipe } from './null-character.pipe';

@Controller('echo')
class EchoController {
  @Post()
  create(@Body() body: Record<string, unknown>): Record<string, unknown> {
    return body;
  }

  @Get()
  find(@Query('search') search: string): { search: string } {
    return { search };
  }
}

describe('NullCharacterPipe — contrato HTTP', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    app = await createHttpContractApp({
      controllers: [EchoController],
      providers: [{ provide: APP_PIPE, useClass: NullCharacterPipe }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('deve responder 400 com o caminho completo de cada campo do corpo', async () => {
    const response = await request(app.getHttpServer())
      .post('/echo')
      .send({ label: 'a\u0000b', congregations: [{ name: '\u0000' }], quantity: 1 })
      .expect(400);

    expect(response.body).toEqual({
      statusCode: 400,
      message: ['O texto contém um caractere inválido', 'O texto contém um caractere inválido'],
      error: 'Bad Request',
      fields: [
        { field: 'label', message: 'O texto contém um caractere inválido' },
        { field: 'congregations.0.name', message: 'O texto contém um caractere inválido' },
      ],
    });
  });

  it('deve responder 400 apontando o parâmetro da query', async () => {
    const response = await request(app.getHttpServer()).get('/echo?search=a%00b').expect(400);

    expect(response.body).toMatchObject({ fields: [{ field: 'search' }] });
  });

  it('deve deixar passar o corpo sem caractere nulo', async () => {
    const body = { label: 'Viação São João\n', nested: { value: null, list: [1, true] } };

    const response = await request(app.getHttpServer()).post('/echo').send(body).expect(201);

    expect(response.body).toEqual(body);
  });
});
