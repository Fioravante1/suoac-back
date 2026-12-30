import request from 'supertest';
import { type TestAppContext, createTestApp } from './support/create-test-app';

describe('Prontidão da API (e2e)', () => {
  let context: TestAppContext;

  beforeAll(async () => {
    context = await createTestApp();
  });

  afterAll(async () => {
    await context.close();
  });

  it('responde 200 em /ready e /health, sem autenticação, com o banco acessível', async () => {
    await request(context.app.getHttpServer()).get('/ready').expect(200, { status: 'ok' });
    await request(context.app.getHttpServer()).get('/health').expect(200, { status: 'ok' });
  });
});
