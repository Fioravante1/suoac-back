import request from 'supertest';
import type { AuthResponse } from '../src/auth/interfaces/auth-response.interface';
import type { CongregationTeamResponse } from '../src/congregation-team/interfaces/congregation-team-response.interface';
import { UserRole } from '../src/generated/prisma/enums';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const PASSWORD = 'SenhaForte@123';

function extractTokenFromEmail(text: string): string {
  const match = /token=([a-f0-9]+)/.exec(text);
  if (!match?.[1]) {
    throw new Error(`Token não encontrado no e-mail: ${text}`);
  }
  return match[1];
}

describe('Equipe da congregação e promoção de assistente (e2e)', () => {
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

  async function seedTeamScenario(): Promise<{
    congAId: string;
    congBId: string;
    circuitToken: string;
    congAToken: string;
    congBToken: string;
  }> {
    const circuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito SP-17', city: 'São Paulo', state: 'SP' },
    });
    const congA = await ctx.prisma.congregation.create({
      data: { code: '31245', name: 'Jardim Paulista', circuitId: circuit.id },
    });
    const congB = await ctx.prisma.congregation.create({
      data: { code: '31246', name: 'Cambuí', circuitId: circuit.id },
    });

    await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      email: 'circuit@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });
    await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      congregationId: congA.id,
      name: 'Ana Souza',
      email: 'ana@suoac.test',
      password: PASSWORD,
      role: UserRole.CONGREGATION_COORDINATOR,
    });
    await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      congregationId: congB.id,
      name: 'Carlos',
      email: 'carlos@suoac.test',
      password: PASSWORD,
      role: UserRole.CONGREGATION_COORDINATOR,
    });

    const [circuitAuth, congAAuth, congBAuth] = await Promise.all([
      loginAs(ctx.app, 'circuit@suoac.test', PASSWORD),
      loginAs(ctx.app, 'ana@suoac.test', PASSWORD),
      loginAs(ctx.app, 'carlos@suoac.test', PASSWORD),
    ]);

    return {
      congAId: congA.id,
      congBId: congB.id,
      circuitToken: circuitAuth.accessToken,
      congAToken: congAAuth.accessToken,
      congBToken: congBAuth.accessToken,
    };
  }

  it('promove assistente por convite, aceita, bloqueia duplicata com 409 e remove acesso derrubando sessão', async () => {
    const { congAId, congAToken } = await seedTeamScenario();

    const promoteRes = await request(ctx.app.getHttpServer())
      .post(`/congregations/${congAId}/team/assistant`)
      .set('Authorization', `Bearer ${congAToken}`)
      .send({ name: 'Paulo Lima', email: 'paulo@suoac.test', phone: '(19) 99812-3344' })
      .expect(201);

    expect(promoteRes.body).toMatchObject({
      name: 'Paulo Lima',
      email: 'paulo@suoac.test',
      phone: '19998123344',
    });

    // Segundo convite enquanto há pendente → 409
    await request(ctx.app.getHttpServer())
      .post(`/congregations/${congAId}/team/assistant`)
      .set('Authorization', `Bearer ${congAToken}`)
      .send({ name: 'Outro', email: 'outro@suoac.test' })
      .expect(409);

    expect(ctx.emails.messages).toHaveLength(1);
    const token = extractTokenFromEmail(ctx.emails.messages[0]!.text);

    const acceptRes = await request(ctx.app.getHttpServer())
      .post(`/invitations/${token}/acceptances`)
      .send({
        name: 'Paulo Lima',
        phone: '19998123344',
        password: PASSWORD,
        termsVersion: '2026-10-26',
      })
      .expect(201);

    const assistantSession = acceptRes.body as AuthResponse;
    expect(assistantSession.user.role).toBe(UserRole.CONGREGATION_ASSISTANT);

    // Assistente não pode gerenciar equipe (403)
    await request(ctx.app.getHttpServer())
      .get(`/congregations/${congAId}/team`)
      .set('Authorization', `Bearer ${assistantSession.accessToken}`)
      .expect(403);

    // Coordenador vê assistente ativo
    const teamRes = await request(ctx.app.getHttpServer())
      .get(`/congregations/${congAId}/team`)
      .set('Authorization', `Bearer ${congAToken}`)
      .expect(200);

    const team = teamRes.body as CongregationTeamResponse;
    expect(team.assistant?.email).toBe('paulo@suoac.test');
    expect(team.pendingInvitation).toBeNull();

    // Segundo assistente enquanto ativo → 409
    await request(ctx.app.getHttpServer())
      .post(`/congregations/${congAId}/team/assistant`)
      .set('Authorization', `Bearer ${congAToken}`)
      .send({ name: 'Segundo', email: 'segundo@suoac.test' })
      .expect(409);

    // Remove acesso do assistente
    await request(ctx.app.getHttpServer())
      .delete(`/congregations/${congAId}/team/assistant`)
      .set('Authorization', `Bearer ${congAToken}`)
      .expect(204);

    // Token do assistente é invalidado imediatamente (sessionVersion incrementado)
    await request(ctx.app.getHttpServer())
      .get('/users/me')
      .set('Authorization', `Bearer ${assistantSession.accessToken}`)
      .expect(401);
  });

  it('registra na auditoria o convite vencido que o convite novo substitui', async () => {
    const { congAId, congAToken } = await seedTeamScenario();
    const invite = (email: string): request.Test =>
      request(ctx.app.getHttpServer())
        .post(`/congregations/${congAId}/team/assistant`)
        .set('Authorization', `Bearer ${congAToken}`)
        .send({ name: 'Paulo Lima', email });
    const first = await invite('primeiro@suoac.test').expect(201);
    const { id: expiredId } = first.body as { id: string };
    await ctx.prisma.invitation.update({ where: { id: expiredId }, data: { expiresAt: new Date(Date.now() - 1000) } });

    await invite('segundo@suoac.test').expect(201);

    const { revokedAt, createdById } = await ctx.prisma.invitation.findUniqueOrThrow({ where: { id: expiredId } });
    const logs = await ctx.prisma.auditLog.findMany({ where: { entityId: expiredId, action: 'UPDATE' } });
    expect(revokedAt).not.toBeNull();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      entity: 'Invitation',
      userId: createdById,
      details: {
        oldValues: { revokedAt: null },
        newValues: { revokedAt: revokedAt?.toISOString(), action: 'REPLACE_EXPIRED' },
      },
    });
  });

  it('reenvia e cancela convite pendente, e bloqueia outros papéis e congregações com 403/404', async () => {
    const { congAId, congBId, circuitToken, congAToken, congBToken } = await seedTeamScenario();

    // Papel de circuito → 403
    await request(ctx.app.getHttpServer())
      .get(`/congregations/${congAId}/team`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .expect(403);

    // Coordenador de outra congregação → 403
    await request(ctx.app.getHttpServer())
      .get(`/congregations/${congAId}/team`)
      .set('Authorization', `Bearer ${congBToken}`)
      .expect(403);

    // Congregação inexistente → 404
    await request(ctx.app.getHttpServer())
      .get('/congregations/99999999-9999-4999-8999-999999999999/team')
      .set('Authorization', `Bearer ${congAToken}`)
      .expect(404);

    // Outra congregação tentando promover → 403
    await request(ctx.app.getHttpServer())
      .post(`/congregations/${congBId}/team/assistant`)
      .set('Authorization', `Bearer ${congAToken}`)
      .send({ name: 'Paulo', email: 'paulo@suoac.test' })
      .expect(403);

    await request(ctx.app.getHttpServer())
      .post(`/congregations/${congAId}/team/assistant`)
      .set('Authorization', `Bearer ${congAToken}`)
      .send({ name: 'A', email: 'invalido' })
      .expect(400);

    await request(ctx.app.getHttpServer())
      .post(`/congregations/${congAId}/team/assistant`)
      .set('Authorization', `Bearer ${congAToken}`)
      .send({ name: 'Ana Duplicada', email: 'ana@suoac.test' })
      .expect(409);

    await request(ctx.app.getHttpServer())
      .post(`/congregations/${congAId}/team/assistant`)
      .set('Authorization', `Bearer ${congAToken}`)
      .send({ name: 'Paulo', email: 'paulo@suoac.test' })
      .expect(201);

    const oldToken = extractTokenFromEmail(ctx.emails.messages[0]!.text);

    await request(ctx.app.getHttpServer())
      .post(`/congregations/${congAId}/team/assistant/invitation/resend`)
      .set('Authorization', `Bearer ${congAToken}`)
      .expect(200);

    expect(ctx.emails.messages).toHaveLength(2);
    const newToken = extractTokenFromEmail(ctx.emails.messages[1]!.text);

    // Token antigo foi substituído na rotação
    await request(ctx.app.getHttpServer()).get(`/invitations/${oldToken}`).expect(404);
    await request(ctx.app.getHttpServer()).get(`/invitations/${newToken}`).expect(200);

    await request(ctx.app.getHttpServer())
      .delete(`/congregations/${congAId}/team/assistant/invitation`)
      .set('Authorization', `Bearer ${congAToken}`)
      .expect(204);

    // Token revogado é recusado com 403 e permite nova promoção
    await request(ctx.app.getHttpServer()).get(`/invitations/${newToken}`).expect(403);

    await request(ctx.app.getHttpServer())
      .post(`/congregations/${congAId}/team/assistant`)
      .set('Authorization', `Bearer ${congAToken}`)
      .send({ name: 'Novo Assistente', email: 'novo@suoac.test' })
      .expect(201);
  });
});
