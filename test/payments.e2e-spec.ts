import request from 'supertest';
import { EventStatus, EventType, PaymentStatus, UserRole } from '../src/generated/prisma/enums';
import type { PaymentResponse } from '../src/payments/interfaces/payment-response.interface';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables, waitForBlockedConnections } from './support/database';

const PASSWORD = 'SenhaForte@123';

describe('Pagamentos (e2e)', () => {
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

  async function seedEventPassenger(totalAmount = 40): Promise<{
    eventPassengerId: string;
    token: string;
  }> {
    const circuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito SP-17', city: 'São Paulo', state: 'SP' },
    });
    const congregation = await ctx.prisma.congregation.create({
      data: { code: 'CONG-01', name: 'Vila Mariana', circuitId: circuit.id },
    });
    const coordinator = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      email: 'coord@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });

    const futureDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const event = await ctx.prisma.event.create({
      data: {
        title: 'Congresso Regional 2026',
        type: EventType.REGIONAL_CONVENTION,
        ticketPrice: totalAmount,
        status: EventStatus.OPEN,
        registrationDeadline: futureDate,
        paymentDeadline: futureDate,
        venue: 'Salão de Assembleias',
        circuitId: circuit.id,
        createdById: coordinator.id,
      },
    });

    const passenger = await ctx.prisma.passenger.create({
      data: {
        name: 'Maria Silva',
        rgEncrypted: 'encrypted-rg',
        rgHash: 'c'.repeat(64),
        congregationId: congregation.id,
      },
    });

    const eventPassenger = await ctx.prisma.eventPassenger.create({
      data: {
        totalAmount,
        eventId: event.id,
        passengerId: passenger.id,
        congregationId: congregation.id,
        registeredById: coordinator.id,
      },
    });

    const auth = await loginAs(ctx.app, 'coord@suoac.test', PASSWORD);

    return { eventPassengerId: eventPassenger.id, token: auth.accessToken };
  }

  it('deve registrar pagamentos com centavos, quitar a inscrição e recalcular ao excluir um pagamento', async () => {
    const { eventPassengerId, token } = await seedEventPassenger(40);
    const paidAt = new Date(Date.now() - 60_000).toISOString();

    // Primeiro pagamento parcial com centavos: R$ 12,35
    const firstResponse = await request(ctx.app.getHttpServer())
      .post(`/event-passengers/${eventPassengerId}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 12.35, paidAt, observations: 'Entrada via PIX' })
      .expect(201);

    const firstPayment = firstResponse.body as PaymentResponse;
    expect(firstPayment.amount).toBe('12.35');

    const afterFirst = await ctx.prisma.eventPassenger.findUniqueOrThrow({ where: { id: eventPassengerId } });
    expect(Number(afterFirst.paidAmount)).toBe(12.35);
    expect(afterFirst.paymentStatus).toBe(PaymentStatus.PARTIAL);

    // Tentativa acima do saldo restante (R$ 27,65) -> 422
    await request(ctx.app.getHttpServer())
      .post(`/event-passengers/${eventPassengerId}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 27.66, paidAt })
      .expect(422);

    // Pagamento do saldo exato com centavos: R$ 27,65 -> quita R$ 40,00
    const secondResponse = await request(ctx.app.getHttpServer())
      .post(`/event-passengers/${eventPassengerId}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 27.65, paidAt })
      .expect(201);

    const secondPayment = secondResponse.body as PaymentResponse;
    expect(secondPayment.amount).toBe('27.65');

    const afterSecond = await ctx.prisma.eventPassenger.findUniqueOrThrow({ where: { id: eventPassengerId } });
    expect(Number(afterSecond.paidAmount)).toBe(40);
    expect(afterSecond.paymentStatus).toBe(PaymentStatus.PAID);

    // Listagem retorna ambos os pagamentos
    const listResponse = await request(ctx.app.getHttpServer())
      .get(`/event-passengers/${eventPassengerId}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect((listResponse.body as PaymentResponse[]).map((p) => p.id)).toEqual(
      expect.arrayContaining([firstPayment.id, secondPayment.id]),
    );

    // Exclusão do segundo pagamento -> volta para PARTIAL com R$ 12,35 pagos
    await request(ctx.app.getHttpServer())
      .delete(`/payments/${secondPayment.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);

    const afterDelete = await ctx.prisma.eventPassenger.findUniqueOrThrow({ where: { id: eventPassengerId } });
    expect(Number(afterDelete.paidAmount)).toBe(12.35);
    expect(afterDelete.paymentStatus).toBe(PaymentStatus.PARTIAL);
  });

  /** Dispara as requisições com a inscrição travada e só a libera com todas em andamento. */
  async function runTogether(eventPassengerId: string, send: (() => request.Test)[]): Promise<number[]> {
    const { statuses } = await ctx.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM event_passengers WHERE id = ${eventPassengerId}::uuid FOR UPDATE`;
        const requests = send.map((start) => start().then(({ status }) => status));
        await waitForBlockedConnections(ctx.prisma, send.length);

        return { statuses: Promise.all(requests) };
      },
      { timeout: 10000 },
    );

    return (await statuses).sort();
  }

  function pay(eventPassengerId: string, token: string, amount: number): request.Test {
    return request(ctx.app.getHttpServer())
      .post(`/event-passengers/${eventPassengerId}/payments`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount, paidAt: '2026-01-01T12:00:00Z' });
  }

  it('deve somar os dois pagamentos registrados ao mesmo tempo na mesma inscrição', async () => {
    const { eventPassengerId, token } = await seedEventPassenger(40);

    const statuses = await runTogether(eventPassengerId, [
      () => pay(eventPassengerId, token, 10),
      () => pay(eventPassengerId, token, 15),
    ]);

    expect(statuses).toEqual([201, 201]);
    const enrollment = await ctx.prisma.eventPassenger.findUniqueOrThrow({ where: { id: eventPassengerId } });
    expect(Number(enrollment.paidAmount)).toBe(25);
  });

  it('deve recusar o segundo de dois pagamentos simultâneos que juntos passam do total', async () => {
    const { eventPassengerId, token } = await seedEventPassenger(40);

    const statuses = await runTogether(eventPassengerId, [
      () => pay(eventPassengerId, token, 40),
      () => pay(eventPassengerId, token, 40),
    ]);

    expect(statuses).toEqual([201, 422]);
    await expect(ctx.prisma.payment.count({ where: { eventPassengerId } })).resolves.toBe(1);
  });

  it('deve descontar uma vez só o pagamento removido duas vezes ao mesmo tempo', async () => {
    const { eventPassengerId, token } = await seedEventPassenger(40);
    const { id } = (await pay(eventPassengerId, token, 10).expect(201)).body as PaymentResponse;
    await pay(eventPassengerId, token, 15).expect(201);
    const removePayment = (): request.Test =>
      request(ctx.app.getHttpServer()).delete(`/payments/${id}`).set('Authorization', `Bearer ${token}`);

    const statuses = await runTogether(eventPassengerId, [removePayment, removePayment]);

    expect(statuses).toEqual([204, 404]);
    const enrollment = await ctx.prisma.eventPassenger.findUniqueOrThrow({ where: { id: eventPassengerId } });
    expect(Number(enrollment.paidAmount)).toBe(15);
  });
});
