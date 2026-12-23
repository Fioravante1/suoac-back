import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mockDeep, mockReset } from 'jest-mock-extended';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { BusOccupancyService } from '../buses/bus-occupancy.service';
import { Prisma, type PrismaClient } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EventOverviewService } from './event-overview.service';

const user: JwtPayload = {
  sub: 'user-1',
  email: 'coord@suoac.test',
  role: 'CIRCUIT_COORDINATOR',
  circuitId: 'circuit-1',
  congregationId: null,
};

interface MockData {
  event?: object;
  congregations?: object[];
  groups?: object[];
  finalizedIds?: string[];
  unpaid?: object;
}

function buildEvent(overrides: object = {}): object {
  return {
    circuitId: 'circuit-1',
    status: 'OPEN',
    registrationDeadline: new Date('2099-01-01T00:00:00Z'),
    allCongregations: true,
    participatingCongregations: [],
    ...overrides,
  };
}

function buildGroup(congregationId: string, paymentStatus: string, count: number, total: string, paid: string): object {
  return {
    congregationId,
    paymentStatus,
    _count: count,
    _sum: { totalAmount: new Prisma.Decimal(total), paidAmount: new Prisma.Decimal(paid) },
  };
}

describe('EventOverviewService', () => {
  let service: EventOverviewService;
  const prismaMock = mockDeep<PrismaClient>();
  const occupancyMock = { getEventOccupancy: jest.fn() };

  beforeEach(async () => {
    mockReset(prismaMock);
    occupancyMock.getEventOccupancy.mockReset().mockResolvedValue({ days: [] });
    prismaMock.$transaction.mockImplementation((callback: unknown) =>
      (callback as (tx: unknown) => Promise<unknown>)(prismaMock),
    );
    mockData();
    const module = await Test.createTestingModule({
      providers: [
        EventOverviewService,
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: BusOccupancyService, useValue: occupancyMock },
      ],
    }).compile();
    service = module.get(EventOverviewService);
  });

  function mockData({
    event = buildEvent(),
    congregations = [],
    groups = [],
    finalizedIds = [],
    unpaid = { _count: 0, _sum: { totalAmount: null, paidAmount: null } },
  }: MockData = {}): void {
    prismaMock.event.findUnique.mockResolvedValue(event as never);
    prismaMock.congregation.findMany.mockResolvedValue(congregations as never);
    (prismaMock.eventPassenger.groupBy as unknown as jest.Mock).mockResolvedValue(groups);
    prismaMock.congregationEventStatus.findMany.mockResolvedValue(
      finalizedIds.map((congregationId) => ({ congregationId })) as never,
    );
    prismaMock.eventPassenger.aggregate.mockResolvedValue(unpaid as never);
  }

  it('deve somar os pagamentos sem os isentos, que contam só como inscritos', async () => {
    mockData({
      congregations: [{ id: 'c-1', name: 'Central', isActive: true }],
      groups: [
        buildGroup('c-1', 'PAID', 2, '80.00', '80.00'),
        buildGroup('c-1', 'PARTIAL', 1, '40.00', '10.10'),
        buildGroup('c-1', 'EXEMPT', 3, '120.00', '0.00'),
      ],
      finalizedIds: ['c-1'],
    });

    const { congregations } = await service.getOverview('event-1', user);

    expect(congregations).toEqual([
      {
        congregationId: 'c-1',
        name: 'Central',
        passengers: 6,
        totalExpected: '120.00',
        totalReceived: '90.10',
        paidPercentage: 75,
        listStatus: 'FINALIZED',
      },
    ]);
  });

  it('deve ordenar por percentual, desempatar por nome e deixar quem não tem percentual no fim', async () => {
    mockData({
      congregations: ['Vazia', 'Zeta', 'Isenta', 'Gratuita', 'Água', 'Baixa'].map((name) => ({
        id: name,
        name,
        isActive: true,
      })),
      groups: [
        buildGroup('Baixa', 'PENDING', 1, '40.00', '0.00'),
        buildGroup('Zeta', 'PAID', 1, '40.00', '40.00'),
        buildGroup('Água', 'PAID', 1, '40.00', '40.00'),
        buildGroup('Isenta', 'EXEMPT', 1, '40.00', '0.00'),
        buildGroup('Gratuita', 'PENDING', 1, '0.00', '0.00'),
      ],
    });

    const { congregations } = await service.getOverview('event-1', user);

    expect(congregations.map(({ name, paidPercentage }) => [name, paidPercentage])).toEqual([
      ['Água', 100],
      ['Zeta', 100],
      ['Baixa', 0],
      ['Gratuita', null],
      ['Isenta', null],
      ['Vazia', null],
    ]);
  });

  it.each([
    ['todas as ativas', buildEvent(), { isActive: true }],
    [
      'só as escolhidas',
      buildEvent({ allCongregations: false, participatingCongregations: [{ congregationId: 'c-2' }] }),
      { isActive: true, id: { in: ['c-2'] } },
    ],
  ])('deve buscar %s e as que têm inscritos', async (_case, event, participants) => {
    mockData({ event, groups: [buildGroup('c-9', 'PAID', 1, '40.00', '40.00')] });

    await service.getOverview('event-1', user);

    expect(prismaMock.congregation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { circuitId: 'circuit-1', OR: [participants, { id: { in: ['c-9'] } }] } }),
    );
  });

  it('deve ler pagamentos e listas só deste evento, no mesmo retrato do banco', async () => {
    await service.getOverview('event-1', user);

    expect(prismaMock.eventPassenger.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: 'event-1' } }),
    );
    expect(prismaMock.congregationEventStatus.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: 'event-1', status: 'FINALIZED' } }),
    );
    expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'RepeatableRead' });
  });

  it('deve contar nas listas pendentes só as congregações ativas', async () => {
    mockData({
      event: buildEvent({ registrationDeadline: new Date(Date.now() + 60_000) }),
      congregations: [
        { id: 'c-1', name: 'Finalizada', isActive: true },
        { id: 'c-2', name: 'Pendente', isActive: true },
        { id: 'c-3', name: 'Desativada', isActive: false },
      ],
      groups: ['c-1', 'c-2', 'c-3'].map((id) => buildGroup(id, 'PAID', 1, '40.00', '40.00')),
      finalizedIds: ['c-1'],
    });

    const { alerts } = await service.getOverview('event-1', user);

    expect(alerts).toEqual([expect.objectContaining({ type: 'REGISTRATION_DEADLINE', pendingListsCount: 1 })]);
  });

  it('deve informar quem não pagou nada, sem contar inscrição de valor zero', async () => {
    mockData({
      unpaid: {
        _count: 2,
        _sum: { totalAmount: new Prisma.Decimal('80'), paidAmount: new Prisma.Decimal('0') },
      },
    });

    const { alerts } = await service.getOverview('event-1', user);

    expect(alerts).toEqual([{ type: 'PENDING_PAYMENTS', severity: 'warning', count: 2, amount: '80.00' }]);
    expect(prismaMock.eventPassenger.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: 'event-1', paymentStatus: 'PENDING', totalAmount: { gt: 0 } } }),
    );
  });

  it.each([
    ['OPEN', 1],
    ['CLOSED', 1],
    ['DRAFT', 0],
    ['FINISHED', 0],
    ['CANCELLED', 0],
  ])('deve manter o ranking e calcular pendências conforme o status %s', async (status, expectedAlerts) => {
    mockData({
      event: buildEvent({ status }),
      congregations: [{ id: 'c-1', name: 'Central', isActive: true }],
    });

    const { congregations, alerts } = await service.getOverview('event-1', user);

    expect(congregations).toHaveLength(1);
    expect(alerts).toHaveLength(expectedAlerts);
    expect(occupancyMock.getEventOccupancy).toHaveBeenCalledTimes(expectedAlerts);
  });

  it('deve lançar 404 quando o evento não existe', async () => {
    prismaMock.event.findUnique.mockResolvedValue(null);

    await expect(service.getOverview('event-1', user)).rejects.toThrow(NotFoundException);
  });

  it('deve lançar 403 para evento de outro circuito, sem ler as inscrições', async () => {
    mockData({ event: buildEvent({ circuitId: 'circuit-2' }) });

    await expect(service.getOverview('event-1', user)).rejects.toThrow(ForbiddenException);
    expect(prismaMock.eventPassenger.groupBy).not.toHaveBeenCalled();
  });
});
