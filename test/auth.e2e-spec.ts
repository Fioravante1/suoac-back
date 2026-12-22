import request from 'supertest';
import type { AuthResponse, ChangePasswordResponse } from '../src/auth/interfaces/auth-response.interface';
import { UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const PASSWORD = 'SenhaForte@123';
const NEW_PASSWORD = 'NovaSenhaForte@456';

describe('Autenticação (e2e)', () => {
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

  async function createCircuitAndCoordinator(
    mustChangePassword = false,
  ): Promise<{ circuitId: string; email: string }> {
    const circuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito SP-17', city: 'São Paulo', state: 'SP' },
    });
    const email = 'coordenador@suoac.test';

    await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      email,
      name: 'Marcos Oliveira',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
      mustChangePassword,
    });

    return { circuitId: circuit.id, email };
  }

  it('deve autenticar com credenciais válidas e recusar senha incorreta com 401', async () => {
    const { email } = await createCircuitAndCoordinator();

    await request(ctx.app.getHttpServer()).post('/auth/login').send({ email, password: 'SenhaErrada@999' }).expect(401);

    const auth = await loginAs(ctx.app, email, PASSWORD);

    expect(auth.accessToken).toEqual(expect.any(String));
    expect(auth.refreshToken).toEqual(expect.any(String));
    expect(auth.user.email).toBe(email);
    expect(auth.user.role).toBe(UserRole.CIRCUIT_COORDINATOR);
  });

  it('deve rotacionar o refresh token e rejeitar o token anterior após a renovação', async () => {
    const { email } = await createCircuitAndCoordinator();
    const initial = await loginAs(ctx.app, email, PASSWORD);

    const refreshResponse = await request(ctx.app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: initial.refreshToken })
      .expect(200);

    const rotated = refreshResponse.body as AuthResponse;
    expect(rotated.refreshToken).not.toBe(initial.refreshToken);

    await request(ctx.app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: initial.refreshToken })
      .expect(401);
  });

  it('deve revogar a sessão no logout e impedir renovação com o refresh token encerrado', async () => {
    const { email } = await createCircuitAndCoordinator();
    const auth = await loginAs(ctx.app, email, PASSWORD);

    await request(ctx.app.getHttpServer())
      .post('/auth/logout')
      .set('Authorization', `Bearer ${auth.accessToken}`)
      .expect(204);

    await request(ctx.app.getHttpServer()).post('/auth/refresh').send({ refreshToken: auth.refreshToken }).expect(401);
  });

  it('deve bloquear rotas comuns até a troca obrigatória de senha no primeiro acesso e liberar depois', async () => {
    const { circuitId, email } = await createCircuitAndCoordinator(true);
    const initial = await loginAs(ctx.app, email, PASSWORD);

    expect(initial.user.mustChangePassword).toBe(true);

    await request(ctx.app.getHttpServer())
      .get(`/circuits/${circuitId}/events`)
      .set('Authorization', `Bearer ${initial.accessToken}`)
      .expect(403);

    const changeResponse = await request(ctx.app.getHttpServer())
      .post('/auth/change-password')
      .set('Authorization', `Bearer ${initial.accessToken}`)
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
      .expect(200);

    const changed = changeResponse.body as ChangePasswordResponse;
    expect(changed.user.mustChangePassword).toBe(false);

    await request(ctx.app.getHttpServer())
      .get(`/circuits/${circuitId}/events`)
      .set('Authorization', `Bearer ${changed.accessToken}`)
      .expect(200);
  });
});
