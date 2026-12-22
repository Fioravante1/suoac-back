import request from 'supertest';
import type { PaginatedResponse } from '../src/common/interfaces/paginated-response.interface';
import { UserRole } from '../src/generated/prisma/enums';
import type { UserResponse } from '../src/users/interfaces/user-response.interface';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const PASSWORD = 'SenhaForte@123';

describe('Celular do coordenador e perfil próprio (e2e)', () => {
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

  async function seedUsers(): Promise<{
    circuitId: string;
    circuitCoordId: string;
    congCoordId: string;
    circuitCoordToken: string;
    congCoordToken: string;
  }> {
    const circuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito SP-17', city: 'São Paulo', state: 'SP' },
    });
    const congregation = await ctx.prisma.congregation.create({
      data: { code: 'CONG-01', name: 'Vila Mariana', circuitId: circuit.id },
    });

    const circuitCoord = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      email: 'circuito@suoac.test',
      name: 'Marcos Oliveira',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });
    await ctx.prisma.user.update({ where: { id: circuitCoord.id }, data: { phone: '11911112222' } });

    const congCoord = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      congregationId: congregation.id,
      email: 'congregacao@suoac.test',
      name: 'Ana Souza',
      password: PASSWORD,
      role: UserRole.CONGREGATION_COORDINATOR,
    });
    await ctx.prisma.user.update({ where: { id: congCoord.id }, data: { phone: '11933334444' } });

    const [circuitAuth, congAuth] = await Promise.all([
      loginAs(ctx.app, 'circuito@suoac.test', PASSWORD),
      loginAs(ctx.app, 'congregacao@suoac.test', PASSWORD),
    ]);

    expect(circuitAuth.user.phone).toBe('11911112222');
    expect(congAuth.user.phone).toBe('11933334444');

    return {
      circuitId: circuit.id,
      circuitCoordId: circuitCoord.id,
      congCoordId: congCoord.id,
      circuitCoordToken: circuitAuth.accessToken,
      congCoordToken: congAuth.accessToken,
    };
  }

  it('deve exibir phone de todos do circuito para papéis de circuito e ocultar de terceiros para papéis de congregação', async () => {
    const { circuitId, circuitCoordId, congCoordId, circuitCoordToken, congCoordToken } = await seedUsers();

    // Coordenador do circuito vê o celular de todos no circuito
    const circuitList = await request(ctx.app.getHttpServer())
      .get(`/circuits/${circuitId}/users`)
      .set('Authorization', `Bearer ${circuitCoordToken}`)
      .expect(200);

    const byCircuit = new Map((circuitList.body as PaginatedResponse<UserResponse>).data.map((u) => [u.id, u.phone]));
    expect(byCircuit.get(circuitCoordId)).toBe('11911112222');
    expect(byCircuit.get(congCoordId)).toBe('11933334444');

    // Coordenador de congregação vê apenas o próprio celular e recebe null para terceiros
    const congList = await request(ctx.app.getHttpServer())
      .get(`/circuits/${circuitId}/users`)
      .set('Authorization', `Bearer ${congCoordToken}`)
      .expect(200);

    const byCong = new Map((congList.body as PaginatedResponse<UserResponse>).data.map((u) => [u.id, u.phone]));
    expect(byCong.get(congCoordId)).toBe('11933334444');
    expect(byCong.get(circuitCoordId)).toBeNull();

    // GET /users/:id segue a mesma regra (terceiro -> null; próprio id -> phone)
    const otherUserAsCong = await request(ctx.app.getHttpServer())
      .get(`/users/${circuitCoordId}`)
      .set('Authorization', `Bearer ${congCoordToken}`)
      .expect(200);
    expect((otherUserAsCong.body as UserResponse).phone).toBeNull();

    const selfAsCong = await request(ctx.app.getHttpServer())
      .get(`/users/${congCoordId}`)
      .set('Authorization', `Bearer ${congCoordToken}`)
      .expect(200);
    expect((selfAsCong.body as UserResponse).phone).toBe('11933334444');

    const otherUserAsCircuit = await request(ctx.app.getHttpServer())
      .get(`/users/${congCoordId}`)
      .set('Authorization', `Bearer ${circuitCoordToken}`)
      .expect(200);
    expect((otherUserAsCircuit.body as UserResponse).phone).toBe('11933334444');
  });

  it('deve permitir ao próprio usuário consultar, corrigir e limpar o celular via GET/PATCH /users/me', async () => {
    const { congCoordId, congCoordToken } = await seedUsers();

    const meBefore = await request(ctx.app.getHttpServer())
      .get('/users/me')
      .set('Authorization', `Bearer ${congCoordToken}`)
      .expect(200);
    expect((meBefore.body as UserResponse).id).toBe(congCoordId);
    expect((meBefore.body as UserResponse).phone).toBe('11933334444');

    // Atualiza nome e celular com máscara -> apara nome e normaliza celular para dígitos
    const updated = await request(ctx.app.getHttpServer())
      .patch('/users/me')
      .set('Authorization', `Bearer ${congCoordToken}`)
      .send({ name: '  Ana Paula Souza  ', phone: '(19) 99888-7766' })
      .expect(200);
    expect((updated.body as UserResponse).name).toBe('Ana Paula Souza');
    expect((updated.body as UserResponse).phone).toBe('19998887766');

    // Nome inválido (vazio ou null) -> 400
    await request(ctx.app.getHttpServer())
      .patch('/users/me')
      .set('Authorization', `Bearer ${congCoordToken}`)
      .send({ name: '   ' })
      .expect(400);

    await request(ctx.app.getHttpServer())
      .patch('/users/me')
      .set('Authorization', `Bearer ${congCoordToken}`)
      .send({ name: null })
      .expect(400);

    // Formato inválido -> 400
    await request(ctx.app.getHttpServer())
      .patch('/users/me')
      .set('Authorization', `Bearer ${congCoordToken}`)
      .send({ phone: '12345' })
      .expect(400);

    // Campo não permitido (tentativa de escalar privilégio) -> 400 via forbidNonWhitelisted
    await request(ctx.app.getHttpServer())
      .patch('/users/me')
      .set('Authorization', `Bearer ${congCoordToken}`)
      .send({ role: UserRole.CIRCUIT_COORDINATOR })
      .expect(400);

    // Limpa com null
    const cleared = await request(ctx.app.getHttpServer())
      .patch('/users/me')
      .set('Authorization', `Bearer ${congCoordToken}`)
      .send({ phone: null })
      .expect(200);
    expect((cleared.body as UserResponse).phone).toBeNull();
  });
});
