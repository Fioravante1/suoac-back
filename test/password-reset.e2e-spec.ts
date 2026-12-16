import request from 'supertest';
import { PASSWORD_RESET } from '../src/auth/password-reset.constants';
import { UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const PASSWORD = 'SenhaAtual@123';
const NEW_PASSWORD = 'NovaSenhaSegura@456';
const TOKEN_PATTERN = /[?&]token=([0-9a-f]{64})/;

function extractToken(text: string): string {
  const match = TOKEN_PATTERN.exec(text);
  if (!match?.[1]) {
    throw new Error(`Token de recuperação não encontrado no e-mail: ${text}`);
  }
  return match[1];
}

describe('Recuperação de senha (e2e)', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await truncateAllTables(ctx.prisma);
    ctx.emails.clear();
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function seedUser(
    email = 'coordenador@suoac.test',
  ): Promise<{ circuitId: string; userId: string; email: string }> {
    const circuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito SP-17', city: 'São Paulo', state: 'SP' },
    });
    const user = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      email,
      name: 'Marcos Oliveira',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });

    return { circuitId: circuit.id, userId: user.id, email };
  }

  it('deve distinguir os quatro estados do token: válido (204), inválido (400), usado (409) e expirado (410)', async () => {
    const { email } = await seedUser();

    // Token inexistente -> 400
    await request(ctx.app.getHttpServer())
      .post('/auth/password-reset-verifications')
      .send({ token: 'a'.repeat(PASSWORD_RESET.TOKEN_HEX_LENGTH) })
      .expect(400);

    // Solicita dois tokens: o primeiro será usado e o segundo será expirado.
    await request(ctx.app.getHttpServer()).post('/auth/password-reset-requests').send({ email }).expect(204);
    await ctx.emails.waitForCount(1);
    const firstToken = extractToken(ctx.emails.messages[0]!.text);

    // Token válido -> 204
    await request(ctx.app.getHttpServer())
      .post('/auth/password-reset-verifications')
      .send({ token: firstToken })
      .expect(204);

    // Consome o primeiro token
    await request(ctx.app.getHttpServer())
      .post('/auth/password-resets')
      .send({ token: firstToken, newPassword: NEW_PASSWORD })
      .expect(204);

    // Token já usado -> 409
    await request(ctx.app.getHttpServer())
      .post('/auth/password-reset-verifications')
      .send({ token: firstToken })
      .expect(409);

    // Segundo token, forçado a expirar no banco -> 410
    await request(ctx.app.getHttpServer()).post('/auth/password-reset-requests').send({ email }).expect(204);
    await ctx.emails.waitForCount(2);
    const secondToken = extractToken(ctx.emails.messages[1]!.text);

    await ctx.prisma.passwordResetRequest.updateMany({
      where: { usedAt: null },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    await request(ctx.app.getHttpServer())
      .post('/auth/password-reset-verifications')
      .send({ token: secondToken })
      .expect(410);
  });

  it('deve respeitar o limite por e-mail sob requisições concorrentes via advisory lock no Postgres', async () => {
    const { email } = await seedUser();
    const totalConcurrent = PASSWORD_RESET.RATE_LIMIT_DEFAULT_MAX + 3;

    const responses = await Promise.all(
      Array.from({ length: totalConcurrent }, () =>
        request(ctx.app.getHttpServer()).post('/auth/password-reset-requests').send({ email }),
      ),
    );

    const statusCounts = responses.reduce<Record<number, number>>((acc, res) => {
      acc[res.status] = (acc[res.status] ?? 0) + 1;
      return acc;
    }, {});

    expect(statusCounts[204]).toBe(PASSWORD_RESET.RATE_LIMIT_DEFAULT_MAX);
    expect(statusCounts[429]).toBe(totalConcurrent - PASSWORD_RESET.RATE_LIMIT_DEFAULT_MAX);

    const persistedRows = await ctx.prisma.passwordResetRequest.count({ where: { email } });
    expect(persistedRows).toBe(PASSWORD_RESET.RATE_LIMIT_DEFAULT_MAX);
  });

  it('deve revogar imediatamente o access token anterior por sessionVersion ao redefinir a senha', async () => {
    const { circuitId, email } = await seedUser();
    const sessionBefore = await loginAs(ctx.app, email, PASSWORD);

    // Access token funciona antes da redefinição
    await request(ctx.app.getHttpServer())
      .get(`/circuits/${circuitId}/events`)
      .set('Authorization', `Bearer ${sessionBefore.accessToken}`)
      .expect(200);

    await request(ctx.app.getHttpServer()).post('/auth/password-reset-requests').send({ email }).expect(204);
    await ctx.emails.waitForCount(1);
    const token = extractToken(ctx.emails.messages[0]!.text);

    await request(ctx.app.getHttpServer())
      .post('/auth/password-resets')
      .send({ token, newPassword: NEW_PASSWORD })
      .expect(204);

    // Mesmo antes da expiração de 15 min, o token antigo é recusado por sessionVersion
    await request(ctx.app.getHttpServer())
      .get(`/circuits/${circuitId}/events`)
      .set('Authorization', `Bearer ${sessionBefore.accessToken}`)
      .expect(401);

    // Login com a nova senha funciona
    const sessionAfter = await loginAs(ctx.app, email, NEW_PASSWORD);
    await request(ctx.app.getHttpServer())
      .get(`/circuits/${circuitId}/events`)
      .set('Authorization', `Bearer ${sessionAfter.accessToken}`)
      .expect(200);
  });
});
