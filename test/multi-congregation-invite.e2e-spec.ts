import * as crypto from 'crypto';
import request from 'supertest';
import type { AuthResponse } from '../src/auth/interfaces/auth-response.interface';
import { UserRole } from '../src/generated/prisma/enums';
import { INVITATION_ERROR_CODE } from '../src/invitations/invitations.constants';
import { createTestUser } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const PASSWORD = 'SenhaForte@123';
const WRONG_PASSWORD = 'OutraSenha@456';

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

describe('Vínculo de usuário existente a outra congregação ao aceitar convite (e2e — SUC-66)', () => {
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

  async function seedScenario(): Promise<{
    circuitId: string;
    otherCircuitId: string;
    congAId: string;
    congBId: string;
    congCId: string;
    otherCongId: string;
    circuitCoordId: string;
    otherCircuitCoordId: string;
    existingUserId: string;
  }> {
    const circuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito SP-17', city: 'São Paulo', state: 'SP' },
    });
    const otherCircuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito RJ-01', city: 'Rio de Janeiro', state: 'RJ' },
    });

    const congA = await ctx.prisma.congregation.create({
      data: { code: 'CONG-A', name: 'Jardim Paulista', circuitId: circuit.id },
    });
    const congB = await ctx.prisma.congregation.create({
      data: { code: 'CONG-B', name: 'Cambuí', circuitId: circuit.id },
    });
    const congC = await ctx.prisma.congregation.create({
      data: { code: 'CONG-C', name: 'Taquaral', circuitId: circuit.id },
    });
    const otherCong = await ctx.prisma.congregation.create({
      data: { code: 'CONG-RJ', name: 'Copacabana', circuitId: otherCircuit.id },
    });

    const circuitCoord = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      email: 'circuit@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });
    const otherCircuitCoord = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: otherCircuit.id,
      email: 'other-circuit@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });
    const existingUser = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      congregationId: congA.id,
      name: 'Ana Souza',
      email: 'ana@suoac.test',
      password: PASSWORD,
      role: UserRole.CONGREGATION_COORDINATOR,
    });

    return {
      circuitId: circuit.id,
      otherCircuitId: otherCircuit.id,
      congAId: congA.id,
      congBId: congB.id,
      congCId: congC.id,
      otherCongId: otherCong.id,
      circuitCoordId: circuitCoord.id,
      otherCircuitCoordId: otherCircuitCoord.id,
      existingUserId: existingUser.id,
    };
  }

  it('vincula usuário existente à nova congregação sem perder acesso à anterior e isola congregações não vinculadas', async () => {
    const { circuitId, congAId, congBId, congCId, circuitCoordId, existingUserId } = await seedScenario();

    const rawToken = 'a'.repeat(64);
    await ctx.prisma.invitation.create({
      data: {
        name: 'Ana Souza',
        email: 'ana@suoac.test',
        phone: '19998123344',
        role: UserRole.CONGREGATION_COORDINATOR,
        tokenHash: sha256(rawToken),
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        circuitId,
        congregationId: congBId,
        createdById: circuitCoordId,
      },
    });

    // Senha errada é recusada com 401 (proteção contra account takeover) e não consome o convite
    await request(ctx.app.getHttpServer())
      .post(`/invitations/${rawToken}/acceptances`)
      .send({
        name: 'Ana Souza',
        phone: '19998123344',
        password: WRONG_PASSWORD,
      })
      .expect(401);

    // Senha correta vincula à congregação B preservando a congregação A
    const acceptRes = await request(ctx.app.getHttpServer())
      .post(`/invitations/${rawToken}/acceptances`)
      .send({
        name: 'Ana Souza',
        phone: '19998123344',
        password: PASSWORD,
      })
      .expect(201);

    const session = acceptRes.body as AuthResponse;
    expect(session.user.id).toBe(existingUserId);
    expect(session.user.congregationId).toBe(congAId);

    const links = await ctx.prisma.userCongregation.findMany({
      where: { userId: existingUserId },
      select: { congregationId: true },
    });
    expect(links.map((l) => l.congregationId).sort()).toEqual([congAId, congBId].sort());

    // Acessa tanto a congregação A quanto a congregação B (checkCongregationPermission)
    await request(ctx.app.getHttpServer())
      .get(`/congregations/${congAId}`)
      .set('Authorization', `Bearer ${session.accessToken}`)
      .expect(200);

    await request(ctx.app.getHttpServer())
      .get(`/congregations/${congBId}`)
      .set('Authorization', `Bearer ${session.accessToken}`)
      .expect(200);

    // Continua bloqueada (403) na congregação C (não vinculada)
    await request(ctx.app.getHttpServer())
      .get(`/congregations/${congCId}`)
      .set('Authorization', `Bearer ${session.accessToken}`)
      .expect(403);

    // Novo convite para congregação já vinculada (B) é recusado com 409
    const duplicateToken = 'c'.repeat(64);
    await ctx.prisma.invitation.create({
      data: {
        name: 'Ana Souza',
        email: 'ana@suoac.test',
        phone: '19998123344',
        role: UserRole.CONGREGATION_COORDINATOR,
        tokenHash: sha256(duplicateToken),
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        circuitId,
        congregationId: congBId,
        createdById: circuitCoordId,
      },
    });

    const dupRes = await request(ctx.app.getHttpServer())
      .post(`/invitations/${duplicateToken}/acceptances`)
      .send({
        name: 'Ana Souza',
        phone: '19998123344',
        password: PASSWORD,
      })
      .expect(409);

    expect((dupRes.body as { code?: string }).code).toBe('INVITATION_EMAIL_ALREADY_REGISTERED');
  });

  it('recusa vínculo cross-circuit com 409 mantendo o isolamento entre circuitos', async () => {
    const { otherCircuitId, otherCongId, otherCircuitCoordId } = await seedScenario();

    const rawToken = 'b'.repeat(64);
    await ctx.prisma.invitation.create({
      data: {
        name: 'Ana Souza',
        email: 'ana@suoac.test',
        phone: '19998123344',
        role: UserRole.CONGREGATION_COORDINATOR,
        tokenHash: sha256(rawToken),
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        circuitId: otherCircuitId,
        congregationId: otherCongId,
        createdById: otherCircuitCoordId,
      },
    });

    const res = await request(ctx.app.getHttpServer())
      .post(`/invitations/${rawToken}/acceptances`)
      .send({
        name: 'Ana Souza',
        phone: '19998123344',
        password: PASSWORD,
      })
      .expect(409);

    expect(res.body).toMatchObject({ code: INVITATION_ERROR_CODE.EMAIL_ALREADY_REGISTERED });
  });
});
