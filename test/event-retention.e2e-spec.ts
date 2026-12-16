import { EventRetentionService } from '../src/events/event-retention.service';
import {
  CongregationListStatus,
  EventStatus,
  EventType,
  ExpenseCategory,
  UserRole,
} from '../src/generated/prisma/enums';
import { createTestUser } from './support/auth';
import { createTestApp, type TestAppContext } from './support/create-test-app';
import { truncateAllTables } from './support/database';

const REFERENCE_NOW = new Date('2026-12-16T15:00:00.000Z');

describe('Retenção de dados de eventos após 2 anos (e2e)', () => {
  let ctx: TestAppContext;
  let retentionService: EventRetentionService;

  beforeAll(async () => {
    ctx = await createTestApp();
    retentionService = ctx.app.get(EventRetentionService);
  });

  beforeEach(async () => {
    await truncateAllTables(ctx.prisma);
    ctx.emails.clear();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('deve apagar em cascata eventos finalizados e cancelados com mais de 2 anos, respeitando casos de borda e mantendo passageiros e usuários intactos', async () => {
    const circuit = await ctx.prisma.circuit.create({
      data: { name: 'Circuito SP-17', city: 'São Paulo', state: 'SP' },
    });
    const congregation = await ctx.prisma.congregation.create({
      data: { code: 'CONG-01', name: 'Vila Mariana', circuitId: circuit.id },
    });
    const coordinator = await createTestUser(ctx.prisma, ctx.hashing, {
      circuitId: circuit.id,
      email: 'coord@suoac.test',
      password: 'SenhaForte@123',
      role: UserRole.CIRCUIT_COORDINATOR,
    });
    const passenger = await ctx.prisma.passenger.create({
      data: {
        name: 'Maria Silva',
        rgEncrypted: 'encrypted-rg',
        rgHash: 'a'.repeat(64),
        congregationId: congregation.id,
      },
    });

    // 1. Evento FINISHED com último dia há mais de 2 anos (2024-12-15 < 2024-12-16) -> deve ser purgado
    const expiredFinished = await ctx.prisma.event.create({
      data: {
        title: 'Assembleia 2024 (expirada)',
        type: EventType.ASSEMBLY,
        ticketPrice: 40,
        status: EventStatus.FINISHED,
        registrationDeadline: new Date('2024-12-01T23:59:59.000Z'),
        paymentDeadline: new Date('2024-12-10T23:59:59.000Z'),
        venue: 'Salão de Assembleias',
        circuitId: circuit.id,
        createdById: coordinator.id,
      },
    });
    const expiredDay = await ctx.prisma.eventDay.create({
      data: {
        eventId: expiredFinished.id,
        dayNumber: 1,
        date: new Date('2024-12-15T00:00:00.000Z'),
        label: 'Domingo',
        departureTime: '06:30',
        returnTime: '18:00',
      },
    });
    const expiredEventPassenger = await ctx.prisma.eventPassenger.create({
      data: {
        eventId: expiredFinished.id,
        passengerId: passenger.id,
        congregationId: congregation.id,
        registeredById: coordinator.id,
        totalAmount: 40,
        paidAmount: 40,
      },
    });
    await ctx.prisma.eventPassengerDay.create({
      data: { eventPassengerId: expiredEventPassenger.id, eventDayId: expiredDay.id },
    });
    await ctx.prisma.payment.create({
      data: {
        eventPassengerId: expiredEventPassenger.id,
        registeredById: coordinator.id,
        amount: 40,
        paidAt: new Date('2024-12-05T12:00:00.000Z'),
      },
    });
    await ctx.prisma.expense.create({
      data: {
        eventId: expiredFinished.id,
        registeredById: coordinator.id,
        description: 'Ônibus 1',
        amount: 1200,
        category: ExpenseCategory.BUS_PAYMENT,
        incurredAt: new Date('2024-12-10T12:00:00.000Z'),
      },
    });
    await ctx.prisma.congregationEventStatus.create({
      data: {
        eventId: expiredFinished.id,
        congregationId: congregation.id,
        status: CongregationListStatus.FINALIZED,
        finalizedById: coordinator.id,
        finalizedAt: new Date('2024-12-01T12:00:00.000Z'),
      },
    });

    // 2. Evento CANCELLED com cancelledAt há mais de 2 anos -> deve ser purgado
    const expiredCancelled = await ctx.prisma.event.create({
      data: {
        title: 'Assembleia Cancelada 2024',
        type: EventType.ASSEMBLY,
        ticketPrice: 40,
        status: EventStatus.CANCELLED,
        cancelledAt: new Date('2024-12-10T12:00:00.000Z'),
        cancelledById: coordinator.id,
        registrationDeadline: new Date('2024-12-20T23:59:59.000Z'),
        paymentDeadline: new Date('2024-12-25T23:59:59.000Z'),
        venue: 'Salão de Assembleias',
        circuitId: circuit.id,
        createdById: coordinator.id,
      },
    });

    // 3. Evento CANCELLED legado (cancelledAt: null) com updatedAt há mais de 2 anos -> deve ser purgado
    const legacyExpiredCancelled = await ctx.prisma.event.create({
      data: {
        title: 'Assembleia Cancelada Legada (expirada)',
        type: EventType.ASSEMBLY,
        ticketPrice: 40,
        status: EventStatus.CANCELLED,
        cancelledAt: null,
        registrationDeadline: new Date('2024-10-01T23:59:59.000Z'),
        paymentDeadline: new Date('2024-10-10T23:59:59.000Z'),
        venue: 'Salão de Assembleias',
        circuitId: circuit.id,
        createdById: coordinator.id,
      },
    });
    await ctx.prisma.$executeRaw`
      UPDATE events SET updated_at = ${new Date('2024-10-01T12:00:00.000Z')} WHERE id = ${legacyExpiredCancelled.id}::uuid
    `;

    // 4. Evento CANCELLED legado (cancelledAt: null) com updatedAt recente -> deve permanecer intacto
    const legacyRecentCancelled = await ctx.prisma.event.create({
      data: {
        title: 'Assembleia Cancelada Legada (recente)',
        type: EventType.ASSEMBLY,
        ticketPrice: 40,
        status: EventStatus.CANCELLED,
        cancelledAt: null,
        registrationDeadline: new Date('2025-10-01T23:59:59.000Z'),
        paymentDeadline: new Date('2025-10-10T23:59:59.000Z'),
        venue: 'Salão de Assembleias',
        circuitId: circuit.id,
        createdById: coordinator.id,
      },
    });

    // 5. Evento FINISHED com múltiplos dias cruzando a fronteira (dia 1 < cutoff, dia 2 == cutoff) -> deve permanecer intacto
    const spanningFinished = await ctx.prisma.event.create({
      data: {
        title: 'Congresso cruzando fronteira de 2 anos',
        type: EventType.REGIONAL_CONVENTION,
        ticketPrice: 40,
        status: EventStatus.FINISHED,
        registrationDeadline: new Date('2024-12-01T23:59:59.000Z'),
        paymentDeadline: new Date('2024-12-10T23:59:59.000Z'),
        venue: 'Salão de Assembleias',
        circuitId: circuit.id,
        createdById: coordinator.id,
      },
    });
    await ctx.prisma.eventDay.createMany({
      data: [
        {
          eventId: spanningFinished.id,
          dayNumber: 1,
          date: new Date('2024-12-15T00:00:00.000Z'),
          label: 'Domingo',
          departureTime: '06:30',
          returnTime: '18:00',
        },
        {
          eventId: spanningFinished.id,
          dayNumber: 2,
          date: new Date('2024-12-16T00:00:00.000Z'),
          label: 'Segunda',
          departureTime: '06:30',
          returnTime: '18:00',
        },
      ],
    });

    // 6. Evento FINISHED sem nenhum EventDay -> não deve ser purgado (sem marco de término)
    const finishedWithoutDays = await ctx.prisma.event.create({
      data: {
        title: 'Evento finalizado sem dias',
        type: EventType.ASSEMBLY,
        ticketPrice: 40,
        status: EventStatus.FINISHED,
        registrationDeadline: new Date('2024-01-01T23:59:59.000Z'),
        paymentDeadline: new Date('2024-01-05T23:59:59.000Z'),
        venue: 'Salão de Assembleias',
        circuitId: circuit.id,
        createdById: coordinator.id,
      },
    });

    // 7. Eventos DRAFT, OPEN e CLOSED antigos -> nunca devem ser purgados pela rotina de retenção
    const [draftEvent, openEvent, closedEvent] = await Promise.all(
      [EventStatus.DRAFT, EventStatus.OPEN, EventStatus.CLOSED].map((status) =>
        ctx.prisma.event.create({
          data: {
            title: `Evento ${status} antigo`,
            type: EventType.ASSEMBLY,
            ticketPrice: 40,
            status,
            registrationDeadline: new Date('2024-01-01T23:59:59.000Z'),
            paymentDeadline: new Date('2024-01-05T23:59:59.000Z'),
            venue: 'Salão de Assembleias',
            circuitId: circuit.id,
            createdById: coordinator.id,
          },
        }),
      ),
    );

    const firstRun = await retentionService.purgeExpiredEvents(REFERENCE_NOW);
    expect(firstRun).toEqual({ purged: 3, finished: 1, cancelled: 2 });

    // Eventos expirados e todas as tabelas filhas foram removidos em cascata
    expect(await ctx.prisma.event.findUnique({ where: { id: expiredFinished.id } })).toBeNull();
    expect(await ctx.prisma.event.findUnique({ where: { id: expiredCancelled.id } })).toBeNull();
    expect(await ctx.prisma.event.findUnique({ where: { id: legacyExpiredCancelled.id } })).toBeNull();
    expect(await ctx.prisma.eventDay.count({ where: { eventId: expiredFinished.id } })).toBe(0);
    expect(await ctx.prisma.eventPassenger.count({ where: { eventId: expiredFinished.id } })).toBe(0);
    expect(await ctx.prisma.eventPassengerDay.count()).toBe(0);
    expect(await ctx.prisma.payment.count()).toBe(0);
    expect(await ctx.prisma.expense.count()).toBe(0);
    expect(await ctx.prisma.congregationEventStatus.count()).toBe(0);

    // Eventos recentes, sem dias ou ativos permanecem intactos
    expect(await ctx.prisma.event.findUnique({ where: { id: legacyRecentCancelled.id } })).not.toBeNull();
    expect(await ctx.prisma.event.findUnique({ where: { id: spanningFinished.id } })).not.toBeNull();
    expect(await ctx.prisma.event.findUnique({ where: { id: finishedWithoutDays.id } })).not.toBeNull();
    expect(await ctx.prisma.event.findUnique({ where: { id: draftEvent!.id } })).not.toBeNull();
    expect(await ctx.prisma.event.findUnique({ where: { id: openEvent!.id } })).not.toBeNull();
    expect(await ctx.prisma.event.findUnique({ where: { id: closedEvent!.id } })).not.toBeNull();

    // Cadastro dos irmãos e usuários permanecem intactos
    expect(await ctx.prisma.passenger.findUnique({ where: { id: passenger.id } })).not.toBeNull();
    expect(await ctx.prisma.user.findUnique({ where: { id: coordinator.id } })).not.toBeNull();

    // Audit log de purga gravado apenas para os 3 eventos removidos, sem PII
    const purgeLogs = await ctx.prisma.auditLog.findMany({ where: { action: 'DELETE', entity: 'Event' } });
    expect(purgeLogs.map((log) => log.entityId)).toHaveLength(3);
    expect(purgeLogs.map((log) => log.entityId)).toEqual(
      expect.arrayContaining([expiredFinished.id, expiredCancelled.id, legacyExpiredCancelled.id]),
    );

    // Segunda execução imediata é idempotente
    const secondRun = await retentionService.purgeExpiredEvents(REFERENCE_NOW);
    expect(secondRun).toEqual({ purged: 0, finished: 0, cancelled: 0 });
  });
});
