import { ConflictException, ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import { Prisma, type PrismaClient as PrismaClientType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EventDaysService } from './event-days.service';
import type { EventDayResponse } from './interfaces/event-day-response.interface';

// ── Types ────────────────────────────────────────────────────────
interface PrismaEventDay {
  id: string;
  dayNumber: number;
  date: Date;
  label: string;
  departureTime: string;
  returnTime: string;
  status: string;
  eventId: string;
}

interface PrismaEvent {
  id: string;
  status: string;
  type: string;
  circuitId: string;
}

type PrismaEventDayWithEvent = PrismaEventDay & { event: PrismaEvent };

// ── Helpers ──────────────────────────────────────────────────────
const eventId = 'e1e2e3e4-0000-0000-0000-000000000001';
const dayId = 'd1d2d3d4-0000-0000-0000-000000000001';
const CIRCUIT_ID = 'circuit-a';

function buildEvent(overrides: Partial<PrismaEvent> = {}): PrismaEvent {
  return {
    id: overrides.id ?? eventId,
    status: overrides.status ?? 'DRAFT',
    type: overrides.type ?? 'REGIONAL_CONVENTION',
    circuitId: overrides.circuitId ?? CIRCUIT_ID,
  };
}

function buildEventDay(overrides: Partial<PrismaEventDay> = {}): PrismaEventDay {
  return {
    id: overrides.id ?? dayId,
    dayNumber: overrides.dayNumber ?? 1,
    date: overrides.date ?? new Date('2026-07-10T00:00:00Z'),
    label: overrides.label ?? 'Dia 1 - Sexta-feira',
    departureTime: overrides.departureTime ?? '06:00',
    returnTime: overrides.returnTime ?? '18:00',
    status: overrides.status ?? 'ACTIVE',
    eventId: overrides.eventId ?? eventId,
  };
}

function buildEventDayWithEvent(
  dayOverrides: Partial<PrismaEventDay> = {},
  eventOverrides: Partial<PrismaEvent> = {},
): PrismaEventDayWithEvent {
  return {
    ...buildEventDay(dayOverrides),
    event: buildEvent(eventOverrides),
  };
}

function buildExpectedDayResponse(overrides: Partial<EventDayResponse> = {}): EventDayResponse {
  return {
    id: overrides.id ?? dayId,
    dayNumber: overrides.dayNumber ?? 1,
    date: overrides.date ?? new Date('2026-07-10T00:00:00Z'),
    label: overrides.label ?? 'Dia 1 - Sexta-feira',
    departureTime: overrides.departureTime ?? '06:00',
    returnTime: overrides.returnTime ?? '18:00',
    status: overrides.status ?? 'ACTIVE',
    eventId: overrides.eventId ?? eventId,
  };
}

function buildUser(overrides: Partial<JwtPayload> = {}): JwtPayload {
  return {
    sub: overrides.sub ?? 'u1u2u3u4-0000-0000-0000-000000000001',
    email: overrides.email ?? 'user@example.com',
    role: overrides.role ?? 'CIRCUIT_COORDINATOR',
    circuitId: overrides.circuitId ?? CIRCUIT_ID,
    congregationId: overrides.congregationId ?? null,
  };
}

// ── Test Suite ───────────────────────────────────────────────────
describe('EventDaysService', () => {
  let service: EventDaysService;
  let prismaMock: DeepMockProxy<PrismaClientType>;
  let auditMock: { record: jest.Mock };

  beforeEach(async () => {
    auditMock = { record: jest.fn().mockResolvedValue(undefined) };
    prismaMock = mockDeep<PrismaClientType>();
    prismaMock.$transaction.mockImplementation((fn: (tx: PrismaClientType) => Promise<unknown>) => fn(prismaMock));

    const module = await Test.createTestingModule({
      providers: [
        EventDaysService,
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: AuditRecorder, useValue: auditMock },
      ],
    }).compile();

    service = module.get(EventDaysService);
  });

  // ── findByEvent ───────────────────────────────────────────────
  describe('findByEvent', () => {
    it('deve retornar lista ordenada de dias', async () => {
      const days = [
        buildEventDay({ dayNumber: 1 }),
        buildEventDay({ id: 'd2', dayNumber: 2, label: 'Dia 2 - Sábado' }),
      ];

      prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
      prismaMock.eventDay.findMany.mockResolvedValue(days as never);

      const result = await service.findByEvent(eventId, buildUser());

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual(buildExpectedDayResponse());
      expect(result[1]!.dayNumber).toBe(2);
    });

    it('deve lançar NotFoundException quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await expect(service.findByEvent('id-inexistente', buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar ForbiddenException quando circuitId do usuário não coincide', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);

      await expect(service.findByEvent(eventId, buildUser({ circuitId: 'outro-circuito' }))).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  // ── findOne ───────────────────────────────────────────────────
  describe('findOne', () => {
    it('deve retornar o dia do evento', async () => {
      prismaMock.eventDay.findUnique.mockResolvedValue(buildEventDayWithEvent() as never);

      const result = await service.findOne(dayId, buildUser());

      expect(result).toEqual(buildExpectedDayResponse());
    });

    it('deve lançar NotFoundException quando o dia não existe', async () => {
      prismaMock.eventDay.findUnique.mockResolvedValue(null);

      await expect(service.findOne('id-inexistente', buildUser())).rejects.toThrow(NotFoundException);
    });
  });

  // ── update ────────────────────────────────────────────────────
  describe('update', () => {
    it('deve atualizar horários quando evento está em DRAFT', async () => {
      const dayWithEvent = buildEventDayWithEvent({}, { status: 'DRAFT' });
      const updated = buildEventDay({ departureTime: '07:00' });

      prismaMock.eventDay.findUnique.mockResolvedValue(dayWithEvent as never);
      prismaMock.eventDay.update.mockResolvedValue(updated as never);

      const result = await service.update(dayId, { departureTime: '07:00' }, buildUser());

      expect(result.departureTime).toBe('07:00');
    });

    it('deve atualizar horários quando evento está em OPEN', async () => {
      const dayWithEvent = buildEventDayWithEvent({}, { status: 'OPEN' });
      const updated = buildEventDay({ returnTime: '19:00' });

      prismaMock.eventDay.findUnique.mockResolvedValue(dayWithEvent as never);
      prismaMock.eventDay.update.mockResolvedValue(updated as never);

      const result = await service.update(dayId, { returnTime: '19:00' }, buildUser());

      expect(result.returnTime).toBe('19:00');
    });

    it('deve rejeitar edição quando evento está em CLOSED', async () => {
      const dayWithEvent = buildEventDayWithEvent({}, { status: 'CLOSED' });

      prismaMock.eventDay.findUnique.mockResolvedValue(dayWithEvent as never);

      await expect(service.update(dayId, { departureTime: '07:00' }, buildUser())).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve rejeitar edição quando evento está em FINISHED', async () => {
      const dayWithEvent = buildEventDayWithEvent({}, { status: 'FINISHED' });

      prismaMock.eventDay.findUnique.mockResolvedValue(dayWithEvent as never);

      await expect(service.update(dayId, { departureTime: '07:00' }, buildUser())).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve rejeitar edição quando dia está cancelado', async () => {
      const dayWithEvent = buildEventDayWithEvent({ status: 'CANCELLED' }, { status: 'DRAFT' });

      prismaMock.eventDay.findUnique.mockResolvedValue(dayWithEvent as never);

      await expect(service.update(dayId, { departureTime: '07:00' }, buildUser())).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve aceitar body vazio sem alterar campos', async () => {
      const dayWithEvent = buildEventDayWithEvent({}, { status: 'DRAFT' });
      const updated = buildEventDay();

      prismaMock.eventDay.findUnique.mockResolvedValue(dayWithEvent as never);
      prismaMock.eventDay.update.mockResolvedValue(updated as never);

      const result = await service.update(dayId, {}, buildUser());

      expect(result).toEqual(buildExpectedDayResponse());
      expect(prismaMock.eventDay.update).toHaveBeenCalledWith({
        where: { id: dayId },
        data: {},
      });
    });

    it('deve lançar NotFoundException quando o dia não existe', async () => {
      prismaMock.eventDay.findUnique.mockResolvedValue(null);

      await expect(service.update('id-inexistente', { departureTime: '07:00' }, buildUser())).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ── cancel ────────────────────────────────────────────────────
  describe('cancel', () => {
    beforeEach(() => {
      prismaMock.$transaction.mockImplementation((callback: unknown) =>
        (callback as (tx: unknown) => Promise<unknown>)(prismaMock),
      );
    });

    it('deve cancelar um dia ativo quando não é o último', async () => {
      const dayWithEvent = buildEventDayWithEvent({ status: 'ACTIVE' }, { status: 'DRAFT' });
      const cancelled = buildEventDay({ status: 'CANCELLED' });

      prismaMock.eventDay.findUnique.mockResolvedValue(dayWithEvent as never);
      prismaMock.eventDay.count.mockResolvedValue(2);
      prismaMock.eventDay.update.mockResolvedValue(cancelled as never);

      const result = await service.cancel(dayId, buildUser());

      expect(result.status).toBe('CANCELLED');
      expect(prismaMock.eventDay.update).toHaveBeenCalledWith({
        where: { id: dayId },
        data: { status: 'CANCELLED' },
      });
      expect(prismaMock.eventPassengerDay.updateMany).toHaveBeenCalledWith({
        where: { eventDayId: dayId, busId: { not: null } },
        data: { busId: null, seatNumber: null },
      });
    });

    it('deve cancelar o último dia ativo e definir evento como CANCELLED com reset de congregações', async () => {
      const dayWithEvent = buildEventDayWithEvent({ status: 'ACTIVE' }, { status: 'OPEN' });
      const cancelledDay = buildEventDay({ status: 'CANCELLED' });

      prismaMock.eventDay.findUnique.mockResolvedValue(dayWithEvent as never);
      prismaMock.eventDay.count.mockResolvedValue(1);
      prismaMock.eventDay.update.mockResolvedValue(cancelledDay as never);

      const result = await service.cancel(dayId, buildUser());

      expect(result.status).toBe('CANCELLED');
      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
      expect(prismaMock.eventDay.update).toHaveBeenCalled();
      expect(prismaMock.event.update).toHaveBeenCalledWith({
        where: { id: dayWithEvent.eventId },
        data: { status: 'CANCELLED', cancelledAt: expect.any(Date), cancelledById: buildUser().sub },
      });
      expect(prismaMock.congregationEventStatus.updateMany).toHaveBeenCalled();
    });

    it('deve retornar idempotentemente quando dia já está cancelado', async () => {
      const dayWithEvent = buildEventDayWithEvent({ status: 'CANCELLED' }, { status: 'DRAFT' });

      prismaMock.eventDay.findUnique.mockResolvedValue(dayWithEvent as never);

      const result = await service.cancel(dayId, buildUser());

      expect(result.status).toBe('CANCELLED');
      expect(prismaMock.eventDay.update).not.toHaveBeenCalled();
    });

    it('deve auditar o cancelamento do evento junto com o do último dia ativo', async () => {
      prismaMock.eventDay.findUnique.mockResolvedValue(buildEventDayWithEvent({}, { status: 'OPEN' }) as never);
      prismaMock.eventDay.count.mockResolvedValue(1);
      prismaMock.eventDay.update.mockResolvedValue(buildEventDay({ status: 'CANCELLED' }) as never);

      await service.cancel(dayId, buildUser());

      expect(auditMock.record).toHaveBeenCalledWith(prismaMock, {
        action: 'UPDATE',
        entity: 'Event',
        entityId: eventId,
        userId: buildUser().sub,
        oldValues: { status: 'OPEN' },
        newValues: { status: 'CANCELLED' },
      });
    });

    it('não deve auditar o evento quando ainda resta dia ativo', async () => {
      prismaMock.eventDay.findUnique.mockResolvedValue(buildEventDayWithEvent() as never);
      prismaMock.eventDay.count.mockResolvedValue(2);
      prismaMock.eventDay.update.mockResolvedValue(buildEventDay({ status: 'CANCELLED' }) as never);

      await service.cancel(dayId, buildUser());

      expect(auditMock.record).not.toHaveBeenCalledWith(
        prismaMock,
        expect.objectContaining({ action: 'UPDATE', entity: 'Event' }),
      );
    });

    it('deve travar o evento antes de contar os dias ativos', async () => {
      prismaMock.eventDay.findUnique.mockResolvedValue(buildEventDayWithEvent() as never);
      prismaMock.eventDay.count.mockResolvedValue(2);
      prismaMock.eventDay.update.mockResolvedValue(buildEventDay({ status: 'CANCELLED' }) as never);

      await service.cancel(dayId, buildUser());

      const [lockOrder] = prismaMock.$queryRaw.mock.invocationCallOrder;
      const [countOrder] = prismaMock.eventDay.count.mock.invocationCallOrder;
      expect(lockOrder).toBeLessThan(countOrder ?? 0);
    });

    it('deve recusar quando o evento foi encerrado entre a primeira leitura e o lock', async () => {
      prismaMock.eventDay.findUnique
        .mockResolvedValueOnce(buildEventDayWithEvent({}, { status: 'OPEN' }) as never)
        .mockResolvedValueOnce(buildEventDayWithEvent({}, { status: 'CLOSED' }) as never);

      await expect(service.cancel(dayId, buildUser())).rejects.toThrow(UnprocessableEntityException);
      expect(prismaMock.eventDay.update).not.toHaveBeenCalled();
    });

    it('deve rejeitar cancelamento quando evento está em CLOSED', async () => {
      const dayWithEvent = buildEventDayWithEvent({ status: 'ACTIVE' }, { status: 'CLOSED' });

      prismaMock.eventDay.findUnique.mockResolvedValue(dayWithEvent as never);

      await expect(service.cancel(dayId, buildUser())).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve lançar NotFoundException quando o dia não existe', async () => {
      prismaMock.eventDay.findUnique.mockResolvedValue(null);

      await expect(service.cancel('id-inexistente', buildUser())).rejects.toThrow(NotFoundException);
    });
  });

  // ── create ────────────────────────────────────────────────────
  describe('create', () => {
    const dto = { date: '2026-07-11', departureTime: '06:30', returnTime: '19:00' };

    beforeEach(() => {
      prismaMock.$transaction.mockImplementation((callback: unknown) =>
        (callback as (tx: unknown) => Promise<unknown>)(prismaMock),
      );
    });

    it('deve criar o dia e devolvê-lo já com a numeração final', async () => {
      const created = buildEventDay({ id: 'novo', dayNumber: 2, date: new Date('2026-07-11T00:00:00Z') });

      prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
      prismaMock.eventDay.findMany
        .mockResolvedValueOnce([{ date: new Date('2026-07-10T00:00:00Z'), status: 'ACTIVE' }] as never)
        .mockResolvedValueOnce([buildEventDay(), { ...created, label: 'provisório' }] as never);
      prismaMock.eventDay.create.mockResolvedValue({ ...created, dayNumber: -1 } as never);
      prismaMock.eventDay.findUniqueOrThrow.mockResolvedValue({ ...created, label: 'Dia 2 - Sábado' } as never);

      const result = await service.create(eventId, dto, buildUser());

      expect(result).toMatchObject({ id: 'novo', dayNumber: 2, label: 'Dia 2 - Sábado' });
    });

    it('deve renumerar os dias seguintes quando o novo dia vem antes deles', async () => {
      const first = buildEventDay({ id: 'a', dayNumber: 1, date: new Date('2026-07-12T00:00:00Z') });
      const inserted = buildEventDay({ id: 'novo', dayNumber: -1, date: new Date('2026-07-11T00:00:00Z') });

      prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
      prismaMock.eventDay.findMany
        .mockResolvedValueOnce([{ date: first.date, status: 'ACTIVE' }] as never)
        .mockResolvedValueOnce([inserted, first] as never);
      prismaMock.eventDay.create.mockResolvedValue(inserted as never);
      prismaMock.eventDay.findUniqueOrThrow.mockResolvedValue(inserted as never);

      await service.create(eventId, dto, buildUser());

      expect(prismaMock.eventDay.update).toHaveBeenCalledWith({ where: { id: 'a' }, data: { dayNumber: -2 } });
      expect(prismaMock.eventDay.update).toHaveBeenCalledWith({
        where: { id: 'a' },
        data: { dayNumber: 2, label: 'Dia 2 - Domingo' },
      });
      expect(prismaMock.eventDay.update).toHaveBeenCalledWith({
        where: { id: 'novo' },
        data: { dayNumber: 1, label: 'Dia 1 - Sábado' },
      });
    });

    it('deve aceitar o dia em evento OPEN', async () => {
      const inserted = buildEventDay({ id: 'novo', dayNumber: 2, date: new Date('2026-07-11T00:00:00Z') });

      prismaMock.event.findUnique.mockResolvedValue(buildEvent({ status: 'OPEN' }) as never);
      prismaMock.eventDay.findMany
        .mockResolvedValueOnce([{ date: new Date('2026-07-10T00:00:00Z'), status: 'ACTIVE' }] as never)
        .mockResolvedValueOnce([buildEventDay(), { ...inserted, label: 'Dia 2 - Sábado' }] as never);
      prismaMock.eventDay.create.mockResolvedValue(inserted as never);
      prismaMock.eventDay.findUniqueOrThrow.mockResolvedValue(inserted as never);

      await expect(service.create(eventId, dto, buildUser())).resolves.toBeDefined();
    });

    it('deve lançar NotFoundException quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await expect(service.create(eventId, dto, buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar ForbiddenException quando o evento é de outro circuito', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildEvent({ circuitId: 'outro-circuito' }) as never);

      await expect(service.create(eventId, dto, buildUser())).rejects.toThrow(ForbiddenException);
      expect(prismaMock.eventDay.create).not.toHaveBeenCalled();
    });

    it.each(['CLOSED', 'FINISHED', 'CANCELLED'])(
      'deve lançar UnprocessableEntityException quando o evento está em %s',
      async (status) => {
        prismaMock.event.findUnique.mockResolvedValue(buildEvent({ status }) as never);

        await expect(service.create(eventId, dto, buildUser())).rejects.toThrow(UnprocessableEntityException);
      },
    );

    it('deve lançar ConflictException, apontando o campo date, quando já existe dia na data', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
      prismaMock.eventDay.findMany.mockResolvedValue([
        { date: new Date('2026-07-11T00:00:00Z'), status: 'CANCELLED' },
      ] as never);

      const error = await service.create(eventId, dto, buildUser()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({ field: 'date' });
    });

    it('deve lançar UnprocessableEntityException quando a assembleia já tem 1 dia ativo', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildEvent({ type: 'ASSEMBLY' }) as never);
      prismaMock.eventDay.findMany.mockResolvedValue([
        { date: new Date('2026-07-10T00:00:00Z'), status: 'ACTIVE' },
      ] as never);

      await expect(service.create(eventId, dto, buildUser())).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve aceitar um dia na assembleia cujo único dia foi cancelado', async () => {
      const inserted = buildEventDay({ id: 'novo', dayNumber: 2, date: new Date('2026-07-11T00:00:00Z') });

      prismaMock.event.findUnique.mockResolvedValue(buildEvent({ type: 'ASSEMBLY', status: 'OPEN' }) as never);
      prismaMock.eventDay.findMany
        .mockResolvedValueOnce([{ date: new Date('2026-07-10T00:00:00Z'), status: 'CANCELLED' }] as never)
        .mockResolvedValueOnce([{ ...buildEventDay({ status: 'CANCELLED' }) }, inserted] as never);
      prismaMock.eventDay.create.mockResolvedValue(inserted as never);
      prismaMock.eventDay.findUniqueOrThrow.mockResolvedValue(inserted as never);

      await expect(service.create(eventId, dto, buildUser())).resolves.toBeDefined();
    });
  });

  // ── remove ────────────────────────────────────────────────────
  describe('remove', () => {
    beforeEach(() => {
      prismaMock.$transaction.mockImplementation((callback: unknown) =>
        (callback as (tx: unknown) => Promise<unknown>)(prismaMock),
      );
    });

    it('deve remover o dia e renumerar os que sobram', async () => {
      const kept = buildEventDay({
        id: 'b',
        dayNumber: 2,
        date: new Date('2026-07-11T00:00:00Z'),
        label: 'Dia 2 - Sábado',
      });

      prismaMock.eventDay.findUnique.mockResolvedValue(buildEventDayWithEvent() as never);
      prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
      prismaMock.eventDay.count.mockResolvedValue(2);
      prismaMock.eventDay.findMany.mockResolvedValue([kept] as never);

      await service.remove(dayId, buildUser());

      expect(prismaMock.eventDay.delete).toHaveBeenCalledWith({ where: { id: dayId } });
      expect(prismaMock.eventDay.update).toHaveBeenCalledWith({
        where: { id: 'b' },
        data: { dayNumber: 1, label: 'Dia 1 - Sábado' },
      });
    });

    it('deve registrar na auditoria os ônibus removidos com o dia', async () => {
      const bus = { id: 'bus-1', eventDayId: dayId, number: 1, capacity: 46, label: null };
      prismaMock.eventDay.findUnique.mockResolvedValue(buildEventDayWithEvent() as never);
      prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
      prismaMock.eventDay.count.mockResolvedValue(2);
      prismaMock.eventDay.findMany.mockResolvedValue([]);
      prismaMock.bus.findMany.mockResolvedValue([bus] as never);

      await service.remove(dayId, buildUser());

      expect(auditMock.record).toHaveBeenCalledWith(prismaMock, {
        action: 'DELETE',
        entity: 'EventDay',
        entityId: dayId,
        userId: buildUser().sub,
        oldValues: expect.objectContaining({ id: dayId, buses: [bus] }),
        newValues: { renumberedDays: [] },
      });
    });

    it('deve lançar NotFoundException quando o dia não existe', async () => {
      prismaMock.eventDay.findUnique.mockResolvedValue(null);

      await expect(service.remove(dayId, buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar ForbiddenException quando o dia é de outro circuito', async () => {
      prismaMock.eventDay.findUnique.mockResolvedValue(buildEventDayWithEvent({}, { circuitId: 'outro' }) as never);

      await expect(service.remove(dayId, buildUser())).rejects.toThrow(ForbiddenException);
      expect(prismaMock.eventDay.delete).not.toHaveBeenCalled();
    });

    it.each(['OPEN', 'CLOSED', 'CANCELLED'])(
      'deve lançar UnprocessableEntityException quando o evento está em %s',
      async (status) => {
        prismaMock.eventDay.findUnique.mockResolvedValue(buildEventDayWithEvent({}, { status }) as never);
        prismaMock.event.findUnique.mockResolvedValue(buildEvent({ status }) as never);

        await expect(service.remove(dayId, buildUser())).rejects.toThrow(UnprocessableEntityException);
        expect(prismaMock.eventDay.delete).not.toHaveBeenCalled();
      },
    );

    it('deve lançar UnprocessableEntityException ao remover o último dia do evento', async () => {
      prismaMock.eventDay.findUnique.mockResolvedValue(buildEventDayWithEvent() as never);
      prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
      prismaMock.eventDay.count.mockResolvedValue(1);

      await expect(service.remove(dayId, buildUser())).rejects.toThrow(UnprocessableEntityException);
      expect(prismaMock.eventDay.delete).not.toHaveBeenCalled();
    });
  });

  // ── concorrência: o que é conferido dentro da transação ───────
  describe('transação com o evento travado', () => {
    let txMock: DeepMockProxy<PrismaClientType>;

    beforeEach(() => {
      txMock = mockDeep<PrismaClientType>();
      prismaMock.$transaction.mockImplementation((callback: unknown) =>
        (callback as (tx: unknown) => Promise<unknown>)(txMock),
      );
    });

    describe('create', () => {
      const dto = { date: '2026-07-11', departureTime: '06:30', returnTime: '19:00' };
      const inserted = buildEventDay({ id: 'novo', dayNumber: 0, date: new Date('2026-07-11T00:00:00Z') });

      function givenInsert(): void {
        txMock.eventDay.findMany
          .mockResolvedValueOnce([{ date: new Date('2026-07-10T00:00:00Z'), status: 'ACTIVE' }] as never)
          .mockResolvedValueOnce([buildEventDay(), inserted] as never);
        txMock.eventDay.create.mockResolvedValue(inserted as never);
        txMock.eventDay.findUniqueOrThrow.mockResolvedValue(inserted as never);
      }

      it('deve travar o evento, gravar com dayNumber provisório 0 e renumerar com o cliente da transação', async () => {
        prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        txMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        givenInsert();

        await service.create(eventId, dto, buildUser());

        expect(txMock.$queryRaw).toHaveBeenCalledTimes(1);
        expect(txMock.eventDay.create).toHaveBeenCalledWith({ data: expect.objectContaining({ dayNumber: 0 }) });
        expect(txMock.eventDay.update).toHaveBeenCalled();
        expect(prismaMock.eventDay.create).not.toHaveBeenCalled();
        expect(prismaMock.eventDay.update).not.toHaveBeenCalled();
      });

      it('deve lançar UnprocessableEntityException quando o evento foi cancelado depois da primeira leitura', async () => {
        prismaMock.event.findUnique.mockResolvedValue(buildEvent({ status: 'OPEN' }) as never);
        txMock.event.findUnique.mockResolvedValue(buildEvent({ status: 'CANCELLED' }) as never);

        await expect(service.create(eventId, dto, buildUser())).rejects.toThrow(UnprocessableEntityException);
        expect(txMock.eventDay.create).not.toHaveBeenCalled();
      });

      it('deve lançar ConflictException com field date quando outra requisição ocupou a data', async () => {
        prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        txMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        txMock.eventDay.findMany.mockResolvedValue([
          { date: new Date('2026-07-11T00:00:00Z'), status: 'ACTIVE' },
        ] as never);

        const error = await service.create(eventId, dto, buildUser()).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({ field: 'date' });
      });

      it('deve responder 409 com field date quando o unique do banco recusa a data', async () => {
        prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        txMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        txMock.eventDay.findMany.mockResolvedValue([] as never);
        txMock.eventDay.create.mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: '7' }),
        );

        const error = await service.create(eventId, dto, buildUser()).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({ field: 'date' });
      });

      it('deve lançar UnprocessableEntityException ao passar de 14 dias, contando os cancelados', async () => {
        prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        txMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        txMock.eventDay.findMany.mockResolvedValue(
          Array.from({ length: 14 }, (_, index) => ({
            date: new Date(Date.UTC(2026, 8, index + 1)),
            status: index === 0 ? 'CANCELLED' : 'ACTIVE',
          })) as never,
        );

        await expect(service.create(eventId, dto, buildUser())).rejects.toThrow('no máximo 14 dias');
        expect(txMock.eventDay.create).not.toHaveBeenCalled();
      });

      it('deve aceitar o 14º dia', async () => {
        prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        txMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        txMock.eventDay.findMany
          .mockResolvedValueOnce(
            Array.from({ length: 13 }, (_, index) => ({
              date: new Date(Date.UTC(2026, 8, index + 1)),
              status: 'ACTIVE',
            })) as never,
          )
          .mockResolvedValueOnce([inserted] as never);
        txMock.eventDay.create.mockResolvedValue(inserted as never);
        txMock.eventDay.findUniqueOrThrow.mockResolvedValue(inserted as never);

        await expect(service.create(eventId, dto, buildUser())).resolves.toBeDefined();
      });

      it('deve lançar UnprocessableEntityException quando outra requisição já pôs o dia da assembleia', async () => {
        prismaMock.event.findUnique.mockResolvedValue(buildEvent({ type: 'ASSEMBLY' }) as never);
        txMock.event.findUnique.mockResolvedValue(buildEvent({ type: 'ASSEMBLY' }) as never);
        txMock.eventDay.findMany.mockResolvedValue([
          { date: new Date('2026-07-10T00:00:00Z'), status: 'ACTIVE' },
        ] as never);

        await expect(service.create(eventId, dto, buildUser())).rejects.toThrow(UnprocessableEntityException);
        expect(txMock.eventDay.create).not.toHaveBeenCalled();
      });
    });

    describe('remove', () => {
      it('deve travar o evento e apagar e renumerar com o cliente da transação', async () => {
        prismaMock.eventDay.findUnique.mockResolvedValue(buildEventDayWithEvent() as never);
        txMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        txMock.eventDay.findUnique.mockResolvedValue(buildEventDay() as never);
        txMock.eventDay.count.mockResolvedValue(2);
        txMock.eventDay.findMany.mockResolvedValue([] as never);

        await service.remove(dayId, buildUser());

        expect(txMock.$queryRaw).toHaveBeenCalledTimes(1);
        expect(txMock.eventDay.delete).toHaveBeenCalledWith({ where: { id: dayId } });
        expect(txMock.eventDay.findMany).toHaveBeenCalled();
        expect(prismaMock.eventDay.delete).not.toHaveBeenCalled();
      });

      it('deve lançar UnprocessableEntityException quando outro DELETE já levou o evento a 1 dia', async () => {
        prismaMock.eventDay.findUnique.mockResolvedValue(buildEventDayWithEvent() as never);
        txMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        txMock.eventDay.findUnique.mockResolvedValue(buildEventDay() as never);
        txMock.eventDay.count.mockResolvedValue(1);

        await expect(service.remove(dayId, buildUser())).rejects.toThrow(UnprocessableEntityException);
        expect(txMock.eventDay.delete).not.toHaveBeenCalled();
      });

      it('deve lançar NotFoundException quando outro DELETE já apagou o mesmo dia', async () => {
        prismaMock.eventDay.findUnique.mockResolvedValue(buildEventDayWithEvent() as never);
        txMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        txMock.eventDay.findUnique.mockResolvedValue(null);

        await expect(service.remove(dayId, buildUser())).rejects.toThrow(NotFoundException);
        expect(txMock.eventDay.delete).not.toHaveBeenCalled();
      });

      it('deve lançar UnprocessableEntityException quando o evento foi publicado depois da primeira leitura', async () => {
        prismaMock.eventDay.findUnique.mockResolvedValue(buildEventDayWithEvent() as never);
        txMock.event.findUnique.mockResolvedValue(buildEvent({ status: 'OPEN' }) as never);
        txMock.eventDay.findUnique.mockResolvedValue(buildEventDay() as never);

        await expect(service.remove(dayId, buildUser())).rejects.toThrow(UnprocessableEntityException);
        expect(txMock.eventDay.delete).not.toHaveBeenCalled();
      });
    });
  });
});
