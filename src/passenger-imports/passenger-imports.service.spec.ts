import { ConflictException, ForbiddenException, Logger, UnprocessableEntityException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mockDeep, mockReset } from 'jest-mock-extended';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { SeatAllocationService } from '../buses/seat-allocation.service';
import { EncryptionService } from '../common/encryption/encryption.service';
import { CongregationEventStatusService } from '../congregation-event-status/congregation-event-status.service';
import type { PrismaClient } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { PassengerImportRowDto } from './dto/passenger-import-row.dto';
import type { PassengerImportResponse } from './interfaces/passenger-import-response.interface';
import { PassengerImportsService } from './passenger-imports.service';

const RG = { ana: '111111111', bia: '222222222', caio: '333333333' };

const congregationUser: JwtPayload = {
  sub: 'user-1',
  email: 'c@suoac.test',
  role: 'CONGREGATION_COORDINATOR',
  circuitId: 'circuit-1',
  congregationId: 'c-1',
};
const circuitUser: JwtPayload = { ...congregationUser, role: 'CIRCUIT_ASSISTANT', congregationId: null };

function buildEvent(overrides: object = {}): object {
  return {
    id: 'event-1',
    circuitId: 'circuit-1',
    status: 'OPEN',
    ticketPrice: 40,
    allCongregations: true,
    participatingCongregations: [],
    registrationDeadline: new Date('2999-01-01'),
    eventDays: [
      { id: 'day-1', status: 'ACTIVE' },
      { id: 'day-2', status: 'ACTIVE' },
    ],
    ...overrides,
  };
}

function buildRows(...rgs: string[]): PassengerImportRowDto[] {
  return rgs.map((rg, index) => ({ line: index + 2, name: `Pessoa ${index}`, rg }));
}

describe('PassengerImportsService', () => {
  const prismaMock = mockDeep<PrismaClient>();
  const encryption = {
    hash: (value: string): string => `hash-${value}`,
    encrypt: (value: string): string => `cifra-${value}`,
  };
  const listStatus = { ensureNotFinalized: jest.fn() };
  const seats = { lockDays: jest.fn(), fillFreeSeats: jest.fn() };
  const logs: jest.SpyInstance[] = [];
  let service: PassengerImportsService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        PassengerImportsService,
        AuditRecorder,
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: EncryptionService, useValue: encryption },
        { provide: CongregationEventStatusService, useValue: listStatus },
        { provide: SeatAllocationService, useValue: seats },
      ],
    }).compile();
    service = moduleRef.get(PassengerImportsService);
  });

  beforeEach(() => {
    mockReset(prismaMock);
    jest.resetAllMocks();
    logs.splice(
      0,
      logs.length,
      ...(['log', 'debug', 'warn'] as const).map((level) => jest.spyOn(Logger.prototype, level).mockReturnValue()),
    );
    prismaMock.$transaction.mockImplementation((callback: unknown) =>
      (callback as (tx: unknown) => Promise<unknown>)(prismaMock),
    );
    prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
    prismaMock.congregation.findFirst.mockResolvedValue({ circuitId: 'circuit-1' } as never);
    prismaMock.congregation.findMany.mockResolvedValue([{ id: 'c-1' }] as never);
    prismaMock.eventPassenger.findMany.mockResolvedValue([]);
    prismaMock.passenger.findMany.mockResolvedValue([]);
    prismaMock.eventPassengerDay.findMany.mockResolvedValue([]);
    prismaMock.$queryRaw.mockResolvedValue([]);
    prismaMock.passenger.createManyAndReturn.mockImplementation(((args: { data: { rgHash: string }[] }) =>
      Promise.resolve(args.data.map(({ rgHash }) => ({ id: `new-${rgHash}`, rgHash })))) as never);
    prismaMock.eventPassenger.createManyAndReturn.mockImplementation(((args: { data: unknown[] }) =>
      Promise.resolve(args.data)) as never);
  });

  function mockEnrolled(rg: string, congregation = { id: 'c-2', name: 'Beta' }): void {
    prismaMock.eventPassenger.findMany.mockResolvedValueOnce([
      { passenger: { rgHash: `hash-${rg}` }, congregation },
    ] as never);
  }

  function mockRegistered(rg: string): void {
    prismaMock.passenger.findMany.mockResolvedValueOnce([
      { id: 'p-1', name: 'Nome do Cadastro', rgHash: `hash-${rg}` },
    ] as never);
  }

  function enrolledPassengerIds(): string[] {
    const data = prismaMock.eventPassenger.createManyAndReturn.mock.calls[0]?.[0]?.data ?? [];

    return (data as { passengerId: string }[]).map(({ passengerId }) => passengerId);
  }

  describe('preview', () => {
    it('deve classificar os seis casos, na ordem da planilha, sem gravar nada', async () => {
      mockEnrolled(RG.ana);
      mockRegistered(RG.bia);
      const rows = [
        { line: 2, name: 'A', rg: RG.ana },
        { line: 3, name: 'Ana', rg: 'abc' },
        { line: 4, name: 'Ana', rg: RG.ana },
        { line: 5, name: 'Bia da Planilha', rg: RG.bia },
        { line: 6, name: 'Caio', rg: RG.caio },
        { line: 7, name: 'Caio de Novo', rg: RG.caio },
      ];

      const response = await service.preview('event-1', { rows }, congregationUser);

      expect(response.rows.map(({ line, status }) => [line, status])).toEqual([
        [2, 'INVALID_NAME'],
        [3, 'INVALID_RG'],
        [4, 'ALREADY_ENROLLED'],
        [5, 'EXISTING'],
        [6, 'NEW'],
        [7, 'DUPLICATED_IN_FILE'],
      ]);
      expect(response).toMatchObject({
        congregationId: 'c-1',
        totalRows: 6,
        countByStatus: {
          INVALID_NAME: 1,
          INVALID_RG: 1,
          DUPLICATED_IN_FILE: 1,
          ALREADY_ENROLLED: 1,
          EXISTING: 1,
          NEW: 1,
        },
      });
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
      expect(prismaMock.passenger.createManyAndReturn).not.toHaveBeenCalled();
    });

    it('deve dar precedência a ALREADY_ENROLLED sobre EXISTING', async () => {
      mockEnrolled(RG.ana, { id: 'c-1', name: 'Alfa' });
      mockRegistered(RG.ana);

      const { rows } = await service.preview('event-1', { rows: buildRows(RG.ana) }, congregationUser);

      expect(rows[0]).toMatchObject({ status: 'ALREADY_ENROLLED', passengerId: null, name: 'Pessoa 0' });
    });

    it('deve manter o nome do cadastro existente e trazer o último evento', async () => {
      mockRegistered(RG.ana);
      prismaMock.$queryRaw.mockResolvedValue([
        { passengerId: 'p-1', id: 'e-0', title: 'Fé', type: 'ASSEMBLY', startDate: '2026-03-01' },
      ]);

      const { rows } = await service.preview('event-1', { rows: buildRows(RG.ana) }, congregationUser);

      expect(rows).toEqual([
        {
          line: 2,
          status: 'EXISTING',
          name: 'Nome do Cadastro',
          passengerId: 'p-1',
          lastEvent: { id: 'e-0', title: 'Assembleia Fé', startDate: '2026-03-01' },
          enrolledCongregation: null,
        },
      ]);
    });

    it('não deve revelar ao papel de congregação qual outra congregação inscreveu', async () => {
      mockEnrolled(RG.ana);

      const response = await service.preview('event-1', { rows: buildRows(RG.ana) }, congregationUser);

      expect(response.rows[0]).toMatchObject({ status: 'ALREADY_ENROLLED', enrolledCongregation: null });
      expect(JSON.stringify(response)).not.toMatch(/c-2|Beta/);
    });

    it('deve mostrar ao circuito qual congregação inscreveu', async () => {
      mockEnrolled(RG.ana);

      const { rows } = await service.preview(
        'event-1',
        { rows: buildRows(RG.ana), congregationId: 'c-1' },
        circuitUser,
      );

      expect(rows[0]?.enrolledCongregation).toEqual({ id: 'c-2', name: 'Beta' });
    });
  });

  describe('congregação da lista', () => {
    const multiUser: JwtPayload = { ...congregationUser, congregationIds: ['c-1', 'c-2'] };
    const rows = buildRows(RG.ana);

    it('deve exigir a congregação do circuito, mesmo quando o usuário tem uma vinculada', async () => {
      await expect(service.preview('event-1', { rows }, { ...circuitUser, congregationId: 'c-1' })).rejects.toThrow(
        'Informe a congregação da lista',
      );
    });

    it('deve exigir a congregação de quem tem mais de uma participante', async () => {
      prismaMock.congregation.findMany.mockResolvedValue([{ id: 'c-1' }, { id: 'c-2' }] as never);

      await expect(service.preview('event-1', { rows }, multiUser)).rejects.toThrow('Informe a congregação da lista');
    });

    it('deve usar a única participante de quem tem várias', async () => {
      prismaMock.congregation.findMany.mockResolvedValue([{ id: 'c-1' }, { id: 'c-2' }] as never);
      prismaMock.event.findUnique.mockResolvedValue(
        buildEvent({ allCongregations: false, participatingCongregations: [{ congregationId: 'c-2' }] }) as never,
      );

      await expect(service.preview('event-1', { rows }, multiUser)).resolves.toMatchObject({ congregationId: 'c-2' });
    });

    it('deve recusar outra congregação ao papel de congregação', async () => {
      await expect(
        service.preview('event-1', { rows, congregationId: 'c-9' }, congregationUser),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('deve recusar o usuário de congregação sem vínculo', async () => {
      await expect(
        service.preview('event-1', { rows }, { ...congregationUser, congregationId: null }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('deve recusar ao circuito a congregação de outro circuito', async () => {
      prismaMock.congregation.findFirst.mockResolvedValue({ circuitId: 'circuit-2' } as never);

      await expect(service.preview('event-1', { rows, congregationId: 'c-9' }, circuitUser)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  describe('confirm', () => {
    const dayIds = ['day-1', 'day-2'];

    function confirm(rows: PassengerImportRowDto[]): Promise<PassengerImportResponse> {
      return service.confirm('event-1', { rows, dayIds }, congregationUser);
    }

    it('deve inscrever novos e existentes em lote, com o valor dos dias e status pendente', async () => {
      mockRegistered(RG.ana);

      const response = await confirm(buildRows(RG.ana, RG.bia));

      expect(response).toEqual({
        congregationId: 'c-1',
        enrolledCount: 2,
        createdPassengerCount: 1,
        alreadyEnrolledCount: 0,
        days: [
          { eventDayId: 'day-1', withoutSeatCount: 0 },
          { eventDayId: 'day-2', withoutSeatCount: 0 },
        ],
      });
      expect(enrolledPassengerIds()).toEqual(['p-1', `new-hash-${RG.bia}`]);
      expect(prismaMock.eventPassenger.createManyAndReturn.mock.calls[0]?.[0]?.data).toEqual([
        expect.objectContaining({
          totalAmount: '80.00',
          paidAmount: 0,
          paymentStatus: 'PENDING',
          registeredById: 'user-1',
        }),
        expect.objectContaining({ totalAmount: '80.00', congregationId: 'c-1', eventId: 'event-1' }),
      ]);
      expect(prismaMock.eventPassengerDay.createMany.mock.calls[0]?.[0]?.data).toHaveLength(4);
      expect(prismaMock.passenger.createManyAndReturn).toHaveBeenCalledTimes(1);
      expect(prismaMock.passenger.update).not.toHaveBeenCalled();
    });

    it('deve travar o evento, depois os dias, e só então ler os inscritos', async () => {
      await confirm(buildRows(RG.ana));

      const [lockEventOrder] = prismaMock.$queryRaw.mock.invocationCallOrder;
      const [lockDaysOrder] = seats.lockDays.mock.invocationCallOrder;
      const [readOrder] = prismaMock.eventPassenger.findMany.mock.invocationCallOrder;

      expect(lockEventOrder).toBeLessThan(lockDaysOrder!);
      expect(lockDaysOrder).toBeLessThan(readOrder!);
      expect(prismaMock.$transaction.mock.calls[0]?.[1]).toEqual({ timeout: 15000 });
      expect(seats.fillFreeSeats).toHaveBeenCalledWith(prismaMock, dayIds, 'REGISTRATION', 'user-1');
    });

    it('deve gerar ids crescentes, para a fila de poltronas seguir a planilha', async () => {
      await confirm(buildRows(...Array.from({ length: 50 }, (_, index) => String(100000 + index))));

      const data = prismaMock.eventPassenger.createManyAndReturn.mock.calls[0]?.[0]?.data as { id: string }[];
      const ids = data.map(({ id }) => id);

      expect(ids).toEqual([...ids].sort());
    });

    it('deve ignorar todos no reenvio da mesma lista, sem gravar nada', async () => {
      mockEnrolled(RG.ana, { id: 'c-1', name: 'Alfa' });

      await expect(confirm(buildRows(RG.ana))).resolves.toMatchObject({
        enrolledCount: 0,
        createdPassengerCount: 0,
        alreadyEnrolledCount: 1,
      });
      expect(prismaMock.passenger.createManyAndReturn).not.toHaveBeenCalled();
      expect(prismaMock.eventPassenger.createManyAndReturn).not.toHaveBeenCalled();
      expect(prismaMock.auditLog.createMany).not.toHaveBeenCalled();
    });

    it('deve informar quantos ficaram sem poltrona em cada dia, sem erro', async () => {
      prismaMock.eventPassengerDay.findMany.mockResolvedValue([
        { eventDayId: 'day-2' },
        { eventDayId: 'day-1' },
        { eventDayId: 'day-2' },
      ] as never);

      const { days } = await confirm(buildRows(RG.ana, RG.bia));

      expect(days).toEqual([
        { eventDayId: 'day-1', withoutSeatCount: 1 },
        { eventDayId: 'day-2', withoutSeatCount: 2 },
      ]);
    });

    it('deve aproveitar o cadastro que outro pedido gravou no meio da importação', async () => {
      prismaMock.passenger.createManyAndReturn.mockReset().mockResolvedValue([]);
      prismaMock.passenger.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 'p-concorrente', rgHash: `hash-${RG.ana}` }] as never);

      await expect(confirm(buildRows(RG.ana))).resolves.toMatchObject({ enrolledCount: 1, createdPassengerCount: 0 });
      expect(enrolledPassengerIds()).toEqual(['p-concorrente']);
    });

    it('deve abortar a importação inteira quando um cadastro concorrente some antes da releitura', async () => {
      prismaMock.passenger.createManyAndReturn
        .mockReset()
        .mockResolvedValue([{ id: 'p-bia', rgHash: `hash-${RG.bia}` }] as never);

      await expect(confirm(buildRows(RG.ana, RG.bia))).rejects.toBeInstanceOf(ConflictException);
      expect(prismaMock.eventPassenger.createManyAndReturn).not.toHaveBeenCalled();
    });

    it('deve cadastrar em ordem de rgHash e inscrever na ordem da planilha', async () => {
      await confirm(buildRows(RG.caio, RG.ana, RG.bia));

      const data = prismaMock.passenger.createManyAndReturn.mock.calls[0]?.[0]?.data as { rgHash: string }[];

      expect(data.map(({ rgHash }) => rgHash)).toEqual([`hash-${RG.ana}`, `hash-${RG.bia}`, `hash-${RG.caio}`]);
      expect(enrolledPassengerIds()).toEqual([`new-hash-${RG.caio}`, `new-hash-${RG.ana}`, `new-hash-${RG.bia}`]);
    });

    it('deve recusar a lista finalizada enquanto a importação esperava a trava', async () => {
      listStatus.ensureNotFinalized
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new UnprocessableEntityException('lista finalizada'));

      await expect(confirm(buildRows(RG.ana))).rejects.toThrow('lista finalizada');

      const [lockEventOrder] = prismaMock.$queryRaw.mock.invocationCallOrder;
      const [, recheckOrder] = listStatus.ensureNotFinalized.mock.invocationCallOrder;

      expect(lockEventOrder).toBeLessThan(recheckOrder!);
      expect(listStatus.ensureNotFinalized).toHaveBeenLastCalledWith(
        'event-1',
        'c-1',
        congregationUser,
        'inscrições',
        prismaMock,
      );
      expect(prismaMock.passenger.createManyAndReturn).not.toHaveBeenCalled();
    });

    it('deve recusar a lista com linhas problemáticas antes de abrir a transação', async () => {
      const rows = [
        { line: 2, name: '', rg: RG.ana },
        { line: 3, name: 'Bia', rg: 'x' },
        { line: 4, name: 'Caio', rg: RG.caio },
        { line: 5, name: 'Caio', rg: RG.caio },
      ];

      const error = await confirm(rows).catch((reason: unknown) => reason);

      expect((error as UnprocessableEntityException).getResponse()).toMatchObject({
        code: 'PASSENGER_IMPORT_INVALID_ROWS',
        invalidRows: [
          { line: 2, status: 'INVALID_NAME' },
          { line: 3, status: 'INVALID_RG' },
          { line: 5, status: 'DUPLICATED_IN_FILE' },
        ],
      });
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it.each([
      ['fechou', { status: 'CLOSED' }],
      ['tirou a congregação', { allCongregations: false }],
      ['cancelou o dia', { eventDays: [{ id: 'day-1', status: 'CANCELLED' }] }],
    ])('deve recusar quando o evento %s enquanto a importação esperava a trava', async (_change, overrides) => {
      prismaMock.event.findUnique
        .mockResolvedValueOnce(buildEvent() as never)
        .mockResolvedValueOnce(buildEvent(overrides) as never);

      await expect(confirm(buildRows(RG.ana))).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(prismaMock.eventPassenger.createManyAndReturn).not.toHaveBeenCalled();
    });

    it('deve deixar o circuito importar depois do prazo', async () => {
      prismaMock.event.findUnique.mockResolvedValue(
        buildEvent({ registrationDeadline: new Date('2020-01-01') }) as never,
      );

      await expect(
        service.confirm('event-1', { rows: buildRows(RG.ana), dayIds, congregationId: 'c-1' }, circuitUser),
      ).resolves.toMatchObject({ enrolledCount: 1 });
    });

    it('deve auditar cada cadastro e inscrição só com ids e metadados', async () => {
      await confirm(buildRows(RG.ana));

      const entries = prismaMock.auditLog.createMany.mock.calls.flatMap(([args]) => args?.data ?? []);

      expect(entries).toEqual([
        expect.objectContaining({
          action: 'CREATE',
          entity: 'Passenger',
          userId: 'user-1',
          details: { oldValues: null, newValues: { congregationId: 'c-1', source: 'PASSENGER_IMPORT' } },
        }),
        expect.objectContaining({
          action: 'CREATE',
          entity: 'EventPassenger',
          details: {
            oldValues: null,
            newValues: {
              eventId: 'event-1',
              congregationId: 'c-1',
              passengerId: `new-hash-${RG.ana}`,
              dayIds,
              totalAmount: '80.00',
              paymentStatus: 'PENDING',
              source: 'PASSENGER_IMPORT',
            },
          },
        }),
      ]);
    });

    it('não deve logar RG nem nome', async () => {
      await confirm(buildRows(RG.ana));
      await confirm(buildRows(RG.ana, RG.ana)).catch(() => undefined);

      const messages = JSON.stringify(logs.flatMap((spy) => spy.mock.calls as unknown[][]));

      expect(messages).toContain('importada');
      expect(messages).not.toMatch(new RegExp(`${RG.ana}|Pessoa`));
    });
  });
});
