import request from 'supertest';
import { EventStatus, EventType, PaymentStatus, UserRole } from '../src/generated/prisma/enums';
import type { EventRefundsSummaryResponse, RefundResponse } from '../src/refunds/interfaces/refund-response.interface';
import { createTestUser, loginAs } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const PASSWORD = 'SenhaForte@123';

describe('Devoluções de evento cancelado (e2e)', () => {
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

  async function seedCancelledEventScenario(): Promise<{
    cancelledEventId: string;
    openEventId: string;
    congAId: string;
    congBId: string;
    circuitToken: string;
    congAToken: string;
    otherCircuitToken: string;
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

    const circuitCoord = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      email: 'circuit@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });
    await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      congregationId: congA.id,
      email: 'conga@suoac.test',
      password: PASSWORD,
      role: UserRole.CONGREGATION_COORDINATOR,
    });
    await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: otherCircuit.id,
      email: 'other@suoac.test',
      password: PASSWORD,
      role: UserRole.CIRCUIT_COORDINATOR,
    });

    const futureDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const cancelledEvent = await ctx.prisma.event.create({
      data: {
        title: 'Assembleia Cancelada',
        type: EventType.ASSEMBLY,
        ticketPrice: 100,
        status: EventStatus.CANCELLED,
        cancelledAt: new Date(),
        cancelledById: circuitCoord.id,
        registrationDeadline: futureDate,
        paymentDeadline: futureDate,
        venue: 'Salão de Assembleias',
        circuitId: circuit.id,
        createdById: circuitCoord.id,
      },
    });
    const openEvent = await ctx.prisma.event.create({
      data: {
        title: 'Assembleia Aberta',
        type: EventType.ASSEMBLY,
        ticketPrice: 100,
        status: EventStatus.OPEN,
        registrationDeadline: futureDate,
        paymentDeadline: futureDate,
        venue: 'Salão de Assembleias',
        circuitId: circuit.id,
        createdById: circuitCoord.id,
      },
    });

    const p1 = await ctx.prisma.passenger.create({
      data: { name: 'Ana', rgEncrypted: 'enc1', rgHash: '1'.repeat(64), congregationId: congA.id },
    });
    const p2 = await ctx.prisma.passenger.create({
      data: { name: 'Bruno', rgEncrypted: 'enc2', rgHash: '2'.repeat(64), congregationId: congB.id },
    });

    await ctx.prisma.eventPassenger.createMany({
      data: [
        {
          eventId: cancelledEvent.id,
          passengerId: p1.id,
          congregationId: congA.id,
          registeredById: circuitCoord.id,
          totalAmount: 100,
          paidAmount: 100,
          paymentStatus: PaymentStatus.PAID,
        },
        {
          eventId: cancelledEvent.id,
          passengerId: p2.id,
          congregationId: congB.id,
          registeredById: circuitCoord.id,
          totalAmount: 100,
          paidAmount: 60,
          paymentStatus: PaymentStatus.PARTIAL,
        },
      ],
    });

    const [circuitAuth, congAAuth, otherAuth] = await Promise.all([
      loginAs(ctx.app, 'circuit@suoac.test', PASSWORD),
      loginAs(ctx.app, 'conga@suoac.test', PASSWORD),
      loginAs(ctx.app, 'other@suoac.test', PASSWORD),
    ]);

    return {
      cancelledEventId: cancelledEvent.id,
      openEventId: openEvent.id,
      congAId: congA.id,
      congBId: congB.id,
      circuitToken: circuitAuth.accessToken,
      congAToken: congAAuth.accessToken,
      otherCircuitToken: otherAuth.accessToken,
    };
  }

  it('registra devolução parcial e total, atualiza resumo e recusa excedente com 422', async () => {
    const { cancelledEventId, congAId, circuitToken } = await seedCancelledEventScenario();
    const refundedAt = new Date(Date.now() - 60_000).toISOString();

    const first = await request(ctx.app.getHttpServer())
      .post(`/events/${cancelledEventId}/refunds`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .send({ congregationId: congAId, amount: 40, refundedAt, observations: 'Lote 1' })
      .expect(201);

    const firstBody = first.body as RefundResponse;
    expect(firstBody.amount).toBe('40.00');
    expect(firstBody.congregationName).toBe('Jardim Paulista');

    const overBalance = await request(ctx.app.getHttpServer())
      .post(`/events/${cancelledEventId}/refunds`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .send({ congregationId: congAId, amount: 60.01, refundedAt })
      .expect(422);

    expect(overBalance.body).toMatchObject({ statusCode: 422 });

    await request(ctx.app.getHttpServer())
      .post(`/events/${cancelledEventId}/refunds`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .send({ congregationId: congAId, amount: 60, refundedAt })
      .expect(201);

    const summaryRes = await request(ctx.app.getHttpServer())
      .get(`/events/${cancelledEventId}/refunds/summary`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .expect(200);

    const summary = summaryRes.body as EventRefundsSummaryResponse;
    expect(summary.totals).toMatchObject({
      affectedPassengers: 2,
      paidPassengers: 2,
      totalReceived: '160.00',
      totalRefunded: '100.00',
      totalPending: '60.00',
      totalCongregations: 2,
      settledCongregations: 1,
    });

    const congARow = summary.congregations.find((c) => c.congregationId === congAId);
    expect(congARow).toMatchObject({
      totalReceived: '100.00',
      totalRefunded: '100.00',
      pendingAmount: '0.00',
      refundedPercentage: 100,
      status: 'REFUNDED',
    });

    await request(ctx.app.getHttpServer())
      .delete(`/refunds/${firstBody.id}`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .expect(204);

    const afterDelete = await request(ctx.app.getHttpServer())
      .get(`/events/${cancelledEventId}/refunds/summary`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .expect(200);

    expect((afterDelete.body as EventRefundsSummaryResponse).totals.totalRefunded).toBe('60.00');
  });

  it('recusa devolução e consulta em evento não cancelado com 422', async () => {
    const { openEventId, congAId, circuitToken } = await seedCancelledEventScenario();

    await request(ctx.app.getHttpServer())
      .get(`/events/${openEventId}/refunds/summary`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .expect(422);

    await request(ctx.app.getHttpServer())
      .post(`/events/${openEventId}/refunds`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .send({
        congregationId: congAId,
        amount: 10,
        refundedAt: new Date(Date.now() - 60_000).toISOString(),
      })
      .expect(422);
  });

  it('isola circuito e restringe papel de congregação à própria congregação', async () => {
    const { cancelledEventId, congAId, congBId, congAToken, otherCircuitToken } = await seedCancelledEventScenario();
    const refundedAt = new Date(Date.now() - 60_000).toISOString();

    await request(ctx.app.getHttpServer())
      .get(`/events/${cancelledEventId}/refunds/summary`)
      .set('Authorization', `Bearer ${otherCircuitToken}`)
      .expect(403);

    await request(ctx.app.getHttpServer())
      .post(`/events/${cancelledEventId}/refunds`)
      .set('Authorization', `Bearer ${congAToken}`)
      .send({ congregationId: congBId, amount: 10, refundedAt })
      .expect(403);

    await request(ctx.app.getHttpServer())
      .post(`/events/${cancelledEventId}/refunds`)
      .set('Authorization', `Bearer ${congAToken}`)
      .send({ congregationId: congAId, amount: 50, refundedAt })
      .expect(201);

    const congSummary = await request(ctx.app.getHttpServer())
      .get(`/events/${cancelledEventId}/refunds/summary`)
      .set('Authorization', `Bearer ${congAToken}`)
      .expect(200);

    const body = congSummary.body as EventRefundsSummaryResponse;
    expect(body.congregations).toHaveLength(1);
    expect(body.congregations[0]?.congregationId).toBe(congAId);
    expect(body.totals.totalRefunded).toBe('50.00');

    const congList = await request(ctx.app.getHttpServer())
      .get(`/events/${cancelledEventId}/refunds?congregationId=${congAId}`)
      .set('Authorization', `Bearer ${congAToken}`)
      .expect(200);

    expect(congList.body as RefundResponse[]).toHaveLength(1);

    await request(ctx.app.getHttpServer())
      .get(`/events/${cancelledEventId}/refunds?congregationId=${congBId}`)
      .set('Authorization', `Bearer ${congAToken}`)
      .expect(403);

    const createdId = (congList.body as RefundResponse[])[0]?.id;
    await request(ctx.app.getHttpServer())
      .delete(`/refunds/${createdId}`)
      .set('Authorization', `Bearer ${otherCircuitToken}`)
      .expect(403);

    // A congregação registra a própria devolução, mas não a estorna.
    await request(ctx.app.getHttpServer())
      .delete(`/refunds/${createdId}`)
      .set('Authorization', `Bearer ${congAToken}`)
      .expect(403);
    expect(await ctx.prisma.refund.count({ where: { id: createdId } })).toBe(1);
  });

  it('exporta lista de devoluções em XLSX e PDF', async () => {
    const { cancelledEventId, circuitToken } = await seedCancelledEventScenario();

    const xlsxRes = await request(ctx.app.getHttpServer())
      .get(`/events/${cancelledEventId}/refunds/export?format=xlsx`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .expect(200);

    expect(xlsxRes.headers['content-type']).toContain('spreadsheetml.sheet');
    expect(xlsxRes.headers['content-disposition']).toContain(`devolucoes-${cancelledEventId}.xlsx`);

    const pdfRes = await request(ctx.app.getHttpServer())
      .get(`/events/${cancelledEventId}/refunds/export?format=pdf`)
      .set('Authorization', `Bearer ${circuitToken}`)
      .expect(200);

    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(pdfRes.headers['content-disposition']).toContain(`devolucoes-${cancelledEventId}.pdf`);
  });
});
