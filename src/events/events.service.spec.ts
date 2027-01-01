import { ConflictException, ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { matches, mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import { Prisma, type PrismaClient as PrismaClientType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateEventDto } from './dto/create-event.dto';
import { EventsService } from './events.service';

// ── Types ────────────────────────────────────────────────────────
interface PrismaEvent {
  id: string;
  title: string;
  type: string;
  ticketPrice: { toString: () => string };
  status: string;
  registrationDeadline: Date;
  paymentDeadline: Date;
  publishedAt: Date | null;
  registrationClosedAt: Date | null;
  cancelledAt: Date | null;
  cancelledById: string | null;
  cancelledBy: { id: string; name: string } | null;
  venue: string;
  address: string | null;
  city: string | null;
  state: string | null;
  observations: string | null;
  circuitId: string;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
}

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

type PrismaEventWithDays = PrismaEvent & { eventDays: PrismaEventDay[] };

// ── Helpers ──────────────────────────────────────────────────────
const circuitId = 'a1b2c3d4-0000-0000-0000-000000000001';
const CIRCUIT_ID = circuitId;
const userId = 'u1u2u3u4-0000-0000-0000-000000000001';
const eventId = 'e1e2e3e4-0000-0000-0000-000000000001';

function buildCircuit(): {
  id: string;
  code: string | null;
  name: string;
  city: string;
  state: string;
  createdAt: Date;
  updatedAt: Date;
} {
  return {
    id: circuitId,
    code: 'SP-019-A',
    name: 'SP-019 A',
    city: 'São Paulo',
    state: 'SP',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function buildPrismaEvent(overrides: Partial<PrismaEvent> = {}): PrismaEvent {
  return {
    id: overrides.id ?? eventId,
    title: overrides.title ?? 'Assembleia SP 2026',
    type: overrides.type ?? 'ASSEMBLY',
    ticketPrice: overrides.ticketPrice ?? { toString: () => '25.00' },
    status: overrides.status ?? 'DRAFT',
    registrationDeadline: overrides.registrationDeadline ?? new Date('2026-06-01T00:00:00Z'),
    paymentDeadline: new Date('2026-06-15T00:00:00Z'),
    publishedAt: overrides.publishedAt ?? null,
    registrationClosedAt: overrides.registrationClosedAt ?? null,
    cancelledAt: overrides.cancelledAt ?? null,
    cancelledById: overrides.cancelledById ?? null,
    cancelledBy: overrides.cancelledBy ?? null,
    venue: overrides.venue ?? 'Salão Central',
    address: overrides.address === undefined ? 'Rua das Flores, 100' : overrides.address,
    city: overrides.city === undefined ? 'São Paulo' : overrides.city,
    state: overrides.state === undefined ? 'SP' : overrides.state,
    observations: overrides.observations ?? null,
    circuitId: overrides.circuitId ?? circuitId,
    createdById: overrides.createdById ?? userId,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function buildEventDay(overrides: Partial<PrismaEventDay> = {}): PrismaEventDay {
  return {
    id: overrides.id ?? 'd1d2d3d4-0000-0000-0000-000000000001',
    dayNumber: overrides.dayNumber ?? 1,
    date: overrides.date ?? new Date('2026-07-10T00:00:00Z'),
    label: overrides.label ?? 'Dia 1 - Sexta-feira',
    departureTime: overrides.departureTime ?? '06:00',
    returnTime: overrides.returnTime ?? '18:00',
    status: overrides.status ?? 'ACTIVE',
    eventId: overrides.eventId ?? eventId,
  };
}

function buildPrismaEventWithDays(
  eventOverrides: Partial<PrismaEvent> = {},
  days?: PrismaEventDay[],
): PrismaEventWithDays {
  return {
    ...buildPrismaEvent(eventOverrides),
    eventDays: days ?? [buildEventDay()],
  };
}

function buildCreateDto(overrides: Partial<CreateEventDto> = {}): CreateEventDto {
  return {
    title: 'Assembleia SP 2026',
    type: 'ASSEMBLY',
    ticketPrice: 25,
    registrationDeadline: '2026-06-01',
    paymentDeadline: '2026-06-15',
    venue: 'Salão Central',
    address: 'Rua das Flores, 100',
    city: 'São Paulo',
    state: 'SP',
    date: '2026-07-10',
    departureTime: '06:00',
    returnTime: '18:00',
    ...overrides,
  };
}

function buildUser(overrides: Partial<JwtPayload> = {}): JwtPayload {
  return {
    sub: overrides.sub ?? userId,
    email: overrides.email ?? 'user@example.com',
    role: overrides.role ?? 'CIRCUIT_COORDINATOR',
    circuitId: overrides.circuitId ?? CIRCUIT_ID,
    congregationId: overrides.congregationId ?? null,
  };
}

// ── Test Suite ───────────────────────────────────────────────────
describe('EventsService', () => {
  let service: EventsService;
  let prismaMock: DeepMockProxy<PrismaClientType>;
  let auditMock: jest.Mocked<Pick<AuditRecorder, 'record'>>;

  beforeEach(async () => {
    prismaMock = mockDeep<PrismaClientType>();
    prismaMock.$transaction.mockImplementation((fn: (tx: PrismaClientType) => Promise<unknown>) => fn(prismaMock));
    auditMock = { record: jest.fn().mockResolvedValue(undefined) };

    const module = await Test.createTestingModule({
      providers: [
        EventsService,
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: AuditRecorder, useValue: auditMock },
      ],
    }).compile();

    service = module.get(EventsService);
  });

  // ── create ────────────────────────────────────────────────────
  describe('create', () => {
    it('deve criar uma assembleia com 1 dia', async () => {
      const dto = buildCreateDto();

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.create.mockResolvedValue(buildPrismaEventWithDays() as never);

      const result = await service.create(circuitId, buildUser(), dto);

      expect(result.title).toBe('Assembleia SP 2026');
      expect(result.ticketPrice).toBe('25.00');
      expect(result.days).toHaveLength(1);
      expect(result.days[0]!.label).toBe('Dia 1 - Sexta-feira');

      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            title: dto.title,
            type: 'ASSEMBLY',
            eventDays: {
              create: [
                expect.objectContaining({
                  dayNumber: 1,
                  label: 'Dia 1 - Sexta-feira',
                }),
              ],
            },
          }),
        }),
      );
    });

    it('deve gravar os prazos no fim do dia em São Paulo, e não na meia-noite UTC', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.create.mockResolvedValue(buildPrismaEventWithDays() as never);

      await service.create(
        circuitId,
        buildUser(),
        buildCreateDto({ registrationDeadline: '2026-10-12', paymentDeadline: '2026-10-19' }),
      );

      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            registrationDeadline: new Date('2026-10-13T02:59:59.999Z'),
            paymentDeadline: new Date('2026-10-20T02:59:59.999Z'),
          }),
        }),
      );
    });

    it('deve criar um congresso regional com 3 dias', async () => {
      const dto = buildCreateDto({
        type: 'REGIONAL_CONVENTION' as CreateEventDto['type'],
        title: 'Congresso Regional 2026',
        date: '2026-07-10',
        endDate: '2026-07-12',
      });

      const days = [
        buildEventDay({ dayNumber: 1, date: new Date('2026-07-10T00:00:00Z'), label: 'Dia 1 - Sexta-feira' }),
        buildEventDay({
          id: 'd2',
          dayNumber: 2,
          date: new Date('2026-07-11T00:00:00Z'),
          label: 'Dia 2 - Sábado',
        }),
        buildEventDay({
          id: 'd3',
          dayNumber: 3,
          date: new Date('2026-07-12T00:00:00Z'),
          label: 'Dia 3 - Domingo',
        }),
      ];

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.create.mockResolvedValue(
        buildPrismaEventWithDays({ type: 'REGIONAL_CONVENTION', title: 'Congresso Regional 2026' }, days) as never,
      );

      const result = await service.create(circuitId, buildUser(), dto);

      expect(result.days).toHaveLength(3);
      expect(result.days[0]!.label).toBe('Dia 1 - Sexta-feira');
      expect(result.days[1]!.label).toBe('Dia 2 - Sábado');
      expect(result.days[2]!.label).toBe('Dia 3 - Domingo');

      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eventDays: {
              create: expect.arrayContaining([
                expect.objectContaining({ dayNumber: 1, label: 'Dia 1 - Sexta-feira' }),
                expect.objectContaining({ dayNumber: 2, label: 'Dia 2 - Sábado' }),
                expect.objectContaining({ dayNumber: 3, label: 'Dia 3 - Domingo' }),
              ]),
            },
          }),
        }),
      );
    });

    it('deve gerar labels com dias da semana em português', async () => {
      const dto = buildCreateDto({ date: '2026-07-13' }); // Segunda-feira

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.create.mockResolvedValue(
        buildPrismaEventWithDays({}, [
          buildEventDay({ date: new Date('2026-07-13T00:00:00Z'), label: 'Dia 1 - Segunda-feira' }),
        ]) as never,
      );

      await service.create(circuitId, buildUser(), dto);

      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eventDays: {
              create: [expect.objectContaining({ label: 'Dia 1 - Segunda-feira' })],
            },
          }),
        }),
      );
    });

    it('deve normalizar state para uppercase', async () => {
      const dto = buildCreateDto({ state: 'sp' });

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.create.mockResolvedValue(buildPrismaEventWithDays() as never);

      await service.create(circuitId, buildUser(), dto);

      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ state: 'SP' }),
        }),
      );
    });

    it('deve criar um evento do tipo Outro sem endDate com 1 dia', async () => {
      const dto = buildCreateDto({ type: 'OTHER' as CreateEventDto['type'], endDate: undefined });

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.create.mockResolvedValue(buildPrismaEventWithDays() as never);

      await service.create(circuitId, buildUser(), dto);

      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'OTHER',
            eventDays: { create: [expect.objectContaining({ dayNumber: 1, label: 'Dia 1 - Sexta-feira' })] },
          }),
        }),
      );
    });

    it('deve criar um evento do tipo Outro com um dia por data quando há endDate', async () => {
      const dto = buildCreateDto({
        type: 'OTHER' as CreateEventDto['type'],
        date: '2026-07-10',
        endDate: '2026-07-11',
      });

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.create.mockResolvedValue(buildPrismaEventWithDays() as never);

      await service.create(circuitId, buildUser(), dto);

      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eventDays: {
              create: [
                expect.objectContaining({ dayNumber: 1, label: 'Dia 1 - Sexta-feira' }),
                expect.objectContaining({ dayNumber: 2, label: 'Dia 2 - Sábado' }),
              ],
            },
          }),
        }),
      );
    });

    it('deve lançar UnprocessableEntityException quando endDate < date para o tipo Outro', async () => {
      const dto = buildCreateDto({
        type: 'OTHER' as CreateEventDto['type'],
        date: '2026-07-12',
        endDate: '2026-07-10',
      });

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());

      await expect(service.create(circuitId, buildUser(), dto)).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve aceitar um evento do tipo Outro de 7 dias e recusar o de 8', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.create.mockResolvedValue(buildPrismaEventWithDays() as never);
      const other = { type: 'OTHER' as CreateEventDto['type'], date: '2026-07-10' };

      await expect(
        service.create(circuitId, buildUser(), buildCreateDto({ ...other, endDate: '2026-07-16' })),
      ).resolves.toBeDefined();
      await expect(
        service.create(circuitId, buildUser(), buildCreateDto({ ...other, endDate: '2026-07-17' })),
      ).rejects.toThrow('Um evento do tipo Outro tem no máximo 7 dias');
    });

    it('deve aceitar endDate nulo no tipo Outro como evento de 1 dia', async () => {
      const dto = buildCreateDto({
        type: 'OTHER' as CreateEventDto['type'],
        endDate: null as unknown as undefined,
      });

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.create.mockResolvedValue(buildPrismaEventWithDays() as never);

      await service.create(circuitId, buildUser(), dto);

      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ eventDays: { create: [expect.objectContaining({ dayNumber: 1 })] } }),
        }),
      );
    });

    it('deve lançar NotFoundException quando o circuito não existe', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(null);

      await expect(service.create(circuitId, buildUser(), buildCreateDto())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar UnprocessableEntityException quando endDate < date para congresso', async () => {
      const dto = buildCreateDto({
        type: 'REGIONAL_CONVENTION' as CreateEventDto['type'],
        date: '2026-07-12',
        endDate: '2026-07-10',
      });

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());

      await expect(service.create(circuitId, buildUser(), dto)).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve lançar UnprocessableEntityException quando endDate ausente para congresso', async () => {
      const dto = buildCreateDto({
        type: 'REGIONAL_CONVENTION' as CreateEventDto['type'],
        endDate: undefined,
      });

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());

      await expect(service.create(circuitId, buildUser(), dto)).rejects.toThrow(UnprocessableEntityException);
    });
  });

  describe('create com days', () => {
    const regional = 'REGIONAL_CONVENTION' as CreateEventDto['type'];

    function buildDaysDto(overrides: Partial<CreateEventDto> = {}): CreateEventDto {
      const {
        date: _date,
        departureTime: _departureTime,
        returnTime: _returnTime,
        ...base
      } = buildCreateDto({ type: regional });

      return {
        ...base,
        days: [
          { date: '2026-07-12', departureTime: '07:00', returnTime: '17:00' },
          { date: '2026-07-10', departureTime: '06:00', returnTime: '18:00' },
        ],
        ...overrides,
      };
    }

    it('deve gravar os dias ordenados por data, com número e rótulo pela ordem', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.create.mockResolvedValue(buildPrismaEventWithDays() as never);

      await service.create(circuitId, buildUser(), buildDaysDto());

      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eventDays: {
              create: [
                {
                  dayNumber: 1,
                  date: new Date('2026-07-10T00:00:00Z'),
                  label: 'Dia 1 - Sexta-feira',
                  departureTime: '06:00',
                  returnTime: '18:00',
                },
                {
                  dayNumber: 2,
                  date: new Date('2026-07-12T00:00:00Z'),
                  label: 'Dia 2 - Domingo',
                  departureTime: '07:00',
                  returnTime: '17:00',
                },
              ],
            },
          }),
        }),
      );
    });

    it('deve ignorar date, endDate e horários do formato legado quando days vem', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.create.mockResolvedValue(buildPrismaEventWithDays() as never);
      const dto = buildDaysDto({
        date: '2026-12-01',
        endDate: '2026-11-01',
        departureTime: '01:00',
        returnTime: '02:00',
      });

      await service.create(circuitId, buildUser(), dto);

      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eventDays: {
              create: [
                expect.objectContaining({ date: new Date('2026-07-10T00:00:00Z'), departureTime: '06:00' }),
                expect.objectContaining({ date: new Date('2026-07-12T00:00:00Z'), departureTime: '07:00' }),
              ],
            },
          }),
        }),
      );
    });

    it('deve apontar field days quando não vem days nem os campos legados', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      const { date: _date, ...withoutDate } = buildCreateDto();

      const error = await service.create(circuitId, buildUser(), withoutDate).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UnprocessableEntityException);
      expect((error as UnprocessableEntityException).getResponse()).toMatchObject({ field: 'days' });
    });

    it('deve aceitar 1 dia numa assembleia', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.create.mockResolvedValue(buildPrismaEventWithDays() as never);
      const dto = buildDaysDto({
        type: 'ASSEMBLY',
        days: [{ date: '2026-07-10', departureTime: '06:00', returnTime: '18:00' }],
      });

      await expect(service.create(circuitId, buildUser(), dto)).resolves.toBeDefined();
    });

    it('deve lançar UnprocessableEntityException quando a assembleia tem mais de 1 dia', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());

      await expect(service.create(circuitId, buildUser(), buildDaysDto({ type: 'ASSEMBLY' }))).rejects.toThrow(
        UnprocessableEntityException,
      );
      expect(prismaMock.event.create).not.toHaveBeenCalled();
    });

    it('deve lançar UnprocessableEntityException quando duas datas se repetem', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      const dto = buildDaysDto({
        days: [
          { date: '2026-07-10', departureTime: '06:00', returnTime: '18:00' },
          { date: '2026-07-10', departureTime: '07:00', returnTime: '17:00' },
        ],
      });

      await expect(service.create(circuitId, buildUser(), dto)).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve gravar address, city e state como null quando o formulário envia só o local', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.create.mockResolvedValue(
        buildPrismaEventWithDays({ address: null, city: null, state: null }) as never,
      );
      const { address: _address, city: _city, state: _state, ...withoutPlace } = buildDaysDto();

      const result = await service.create(circuitId, buildUser(), withoutPlace);

      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ address: null, city: null, state: null }) }),
      );
      expect(result).toMatchObject({ address: null, city: null, state: null });
    });
  });

  // ── findByCircuit ─────────────────────────────────────────────
  describe('findByCircuit', () => {
    it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'] as const)(
      'não expõe rascunhos com filtro explícito para %s',
      async (role) => {
        prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
        const result = await service.findByCircuit(circuitId, 1, 20, buildUser({ role }), 'DRAFT');
        expect(result).toEqual({ data: [], meta: { total: 0, page: 1, limit: 20, totalPages: 0 } });
        expect(prismaMock.event.findMany).not.toHaveBeenCalled();
        expect(prismaMock.event.count).not.toHaveBeenCalled();
      },
    );

    it('deve retornar lista paginada de eventos', async () => {
      const events = [buildPrismaEventWithDays(), buildPrismaEventWithDays({ id: 'e2' })];

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.findMany.mockResolvedValue(events as never);
      prismaMock.event.count.mockResolvedValue(2);

      const result = await service.findByCircuit(circuitId, 1, 20, buildUser());

      expect(result.data).toHaveLength(2);
      expect(result.meta).toEqual({ total: 2, page: 1, limit: 20, totalPages: 1 });
    });

    it('deve devolver cada evento com os próprios dias', async () => {
      const convention = buildPrismaEventWithDays({ id: 'e1' }, [
        buildEventDay({ id: 'd1', dayNumber: 1, eventId: 'e1' }),
        buildEventDay({ id: 'd2', dayNumber: 2, eventId: 'e1' }),
      ]);
      const assembly = buildPrismaEventWithDays({ id: 'e2' }, [
        buildEventDay({ id: 'd3', dayNumber: 1, eventId: 'e2' }),
      ]);

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.findMany.mockResolvedValue([convention, assembly] as never);
      prismaMock.event.count.mockResolvedValue(2);

      const result = await service.findByCircuit(circuitId, 1, 20, buildUser());

      expect(result.data.map((event) => event.days.map((day) => day.id))).toEqual([['d1', 'd2'], ['d3']]);
    });

    it('deve pedir os dias na ordem de dayNumber, a mesma do detalhe', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.findMany.mockResolvedValue([] as never);
      prismaMock.event.count.mockResolvedValue(0);

      await service.findByCircuit(circuitId, 1, 20, buildUser());

      expect(prismaMock.event.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            cancelledBy: { select: { id: true, name: true } },
            eventDays: { orderBy: { dayNumber: 'asc' } },
          }),
        }),
      );
    });

    it('deve desempatar pelo id os eventos criados no mesmo instante, para a paginação não repetir nem pular', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.findMany.mockResolvedValue([] as never);
      prismaMock.event.count.mockResolvedValue(0);

      await service.findByCircuit(circuitId, 2, 20, buildUser());

      expect(prismaMock.event.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: 20,
          take: 20,
        }),
      );
    });

    it('deve devolver days vazio para evento sem dias', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.findMany.mockResolvedValue([buildPrismaEventWithDays({}, [])] as never);
      prismaMock.event.count.mockResolvedValue(1);

      const result = await service.findByCircuit(circuitId, 1, 20, buildUser());

      expect(result.data[0]?.days).toEqual([]);
    });

    it('deve calcular totalPages corretamente', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.findMany.mockResolvedValue([buildPrismaEventWithDays()] as never);
      prismaMock.event.count.mockResolvedValue(45);

      const result = await service.findByCircuit(circuitId, 1, 20, buildUser());

      expect(result.meta.totalPages).toBe(3);
    });

    it('deve filtrar por status quando informado', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.findMany.mockResolvedValue([buildPrismaEventWithDays({ status: 'OPEN' })] as never);
      prismaMock.event.count.mockResolvedValue(1);

      const result = await service.findByCircuit(circuitId, 1, 20, buildUser(), 'OPEN');

      expect(result.data).toHaveLength(1);
      expect(prismaMock.event.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { circuitId, status: 'OPEN' },
        }),
      );
      expect(prismaMock.event.count).toHaveBeenCalledWith({
        where: { circuitId, status: 'OPEN' },
      });
    });

    it('deve permitir filtro explícito de status publicado para papéis da congregação', async () => {
      const congregationUser = buildUser({ role: 'CONGREGATION_COORDINATOR', congregationId: 'cong-1' });

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.findMany.mockResolvedValue([buildPrismaEventWithDays({ status: 'OPEN' })] as never);
      prismaMock.event.count.mockResolvedValue(1);

      await service.findByCircuit(circuitId, 1, 20, congregationUser, 'OPEN');

      expect(prismaMock.event.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            circuitId,
            status: 'OPEN',
            OR: [
              { allCongregations: true },
              { participatingCongregations: { some: { congregationId: { in: ['cong-1'] } } } },
            ],
          },
        }),
      );
    });

    it('deve ocultar DRAFT para roles de congregação quando status não informado', async () => {
      const congregationUser = buildUser({ role: 'CONGREGATION_COORDINATOR', congregationId: 'cong-1' });

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.event.findMany.mockResolvedValue([] as never);
      prismaMock.event.count.mockResolvedValue(0);

      await service.findByCircuit(circuitId, 1, 20, congregationUser);

      expect(prismaMock.event.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            circuitId,
            status: { not: 'DRAFT' },
            OR: [
              { allCongregations: true },
              { participatingCongregations: { some: { congregationId: { in: ['cong-1'] } } } },
            ],
          },
        }),
      );
    });

    it('deve lançar NotFoundException quando o circuito não existe', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(null);

      await expect(service.findByCircuit(circuitId, 1, 20, buildUser())).rejects.toThrow(NotFoundException);
    });
  });

  // ── findCurrent ───────────────────────────────────────────────
  describe('findCurrent', () => {
    const now = new Date('2026-08-27T12:00:00Z');

    function dayOn(date: string, overrides: Partial<PrismaEventDay> = {}): PrismaEventDay {
      return buildEventDay({ date: new Date(`${date}T00:00:00Z`), ...overrides });
    }

    function currentEventQuery(): {
      where: {
        OR: Array<{ status: string }>;
        AND?: Array<{ OR?: Array<{ status?: string; allCongregations?: boolean }> }>;
      };
    } {
      return prismaMock.event.findMany.mock.calls[0]?.[0] as never;
    }

    beforeEach(() => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
    });

    it('deve devolver o OPEN de primeiro dia mais cedo quando há mais de um', async () => {
      prismaMock.event.findMany.mockResolvedValue([
        buildPrismaEventWithDays({ id: 'open-outubro', status: 'OPEN' }, [dayOn('2026-10-10')]),
        buildPrismaEventWithDays({ id: 'open-setembro', status: 'OPEN' }, [dayOn('2026-09-05'), dayOn('2026-09-06')]),
      ] as never);

      const result = await service.findCurrent(circuitId, buildUser(), now);

      expect(result?.id).toBe('open-setembro');
    });

    it('deve preferir OPEN a CLOSED e CLOSED a DRAFT', async () => {
      prismaMock.event.findMany.mockResolvedValue([
        buildPrismaEventWithDays({ id: 'draft', status: 'DRAFT' }, [dayOn('2026-08-28')]),
        buildPrismaEventWithDays({ id: 'closed', status: 'CLOSED' }, [dayOn('2026-08-29')]),
        buildPrismaEventWithDays({ id: 'open', status: 'OPEN' }, [dayOn('2026-12-01')]),
      ] as never);

      const result = await service.findCurrent(circuitId, buildUser(), now);

      expect(result?.id).toBe('open');
    });

    it('deve devolver o CLOSED de primeiro dia mais cedo quando não há OPEN', async () => {
      prismaMock.event.findMany.mockResolvedValue([
        buildPrismaEventWithDays({ id: 'draft', status: 'DRAFT' }, [dayOn('2026-08-28')]),
        buildPrismaEventWithDays({ id: 'closed-dezembro', status: 'CLOSED' }, [dayOn('2026-12-01')]),
        buildPrismaEventWithDays({ id: 'closed-hoje', status: 'CLOSED' }, [dayOn('2026-08-27')]),
      ] as never);

      const result = await service.findCurrent(circuitId, buildUser(), now);

      expect(result?.id).toBe('closed-hoje');
    });

    it('deve devolver o rascunho atualizado por último quando não há OPEN nem CLOSED', async () => {
      prismaMock.event.findMany.mockResolvedValue([
        { ...buildPrismaEventWithDays({ id: 'draft-antigo', status: 'DRAFT' }), updatedAt: new Date('2026-08-01') },
        { ...buildPrismaEventWithDays({ id: 'draft-recente', status: 'DRAFT' }), updatedAt: new Date('2026-08-20') },
      ] as never);

      const result = await service.findCurrent(circuitId, buildUser(), now);

      expect(result?.id).toBe('draft-recente');
    });

    it('deve pôr o evento sem dias no fim da fila do seu passo', async () => {
      prismaMock.event.findMany.mockResolvedValue([
        buildPrismaEventWithDays({ id: 'open-sem-dias', status: 'OPEN' }, []),
        buildPrismaEventWithDays({ id: 'open-com-dias', status: 'OPEN' }, [dayOn('2027-01-15')]),
      ] as never);

      const result = await service.findCurrent(circuitId, buildUser(), now);

      expect(result?.id).toBe('open-com-dias');
    });

    it('deve devolver o evento com os dias', async () => {
      prismaMock.event.findMany.mockResolvedValue([
        buildPrismaEventWithDays({ status: 'OPEN' }, [dayOn('2026-09-05'), dayOn('2026-09-06', { dayNumber: 2 })]),
      ] as never);

      const result = await service.findCurrent(circuitId, buildUser(), now);

      expect(result?.days?.map((day) => day.dayNumber)).toEqual([1, 2]);
    });

    it('deve devolver null quando o circuito não tem evento atual', async () => {
      prismaMock.event.findMany.mockResolvedValue([]);

      await expect(service.findCurrent(circuitId, buildUser(), now)).resolves.toBeNull();
    });

    it('deve aceitar CLOSED só quando ainda tem algum dia hoje ou depois, no fuso de São Paulo', async () => {
      prismaMock.event.findMany.mockResolvedValue([]);

      // 27/08 02:00 UTC ainda é 26/08 em São Paulo: um CLOSED cujo último dia é 26/08
      // continua sendo o atual; um que terminou em 25/08 já não é.
      await service.findCurrent(circuitId, buildUser(), new Date('2026-08-27T02:00:00Z'));

      expect(currentEventQuery().where.OR).toContainEqual({
        status: 'CLOSED',
        eventDays: { some: { date: { gte: new Date('2026-08-26T00:00:00.000Z') } } },
      });
    });

    it('deve buscar rascunhos para os papéis do circuito', async () => {
      prismaMock.event.findMany.mockResolvedValue([]);

      await service.findCurrent(circuitId, buildUser({ role: 'CIRCUIT_ASSISTANT' }), now);

      expect(currentEventQuery().where.OR).toContainEqual({ status: 'DRAFT' });
    });

    it('não deve buscar rascunhos para os papéis da congregação', async () => {
      const congregationUser = buildUser({ role: 'CONGREGATION_COORDINATOR', congregationId: 'cong-1' });
      prismaMock.event.findMany.mockResolvedValue([]);

      const result = await service.findCurrent(circuitId, congregationUser, now);

      const statusSteps = currentEventQuery().where.AND?.[0]?.OR ?? [];
      expect(statusSteps.map((step) => step.status)).toEqual(['OPEN', 'CLOSED']);
      expect(result).toBeNull();
    });

    it('nunca deve buscar eventos FINISHED nem CANCELLED', async () => {
      prismaMock.event.findMany.mockResolvedValue([]);

      await service.findCurrent(circuitId, buildUser(), now);

      expect(currentEventQuery().where.OR.map((step) => step.status)).toEqual(['OPEN', 'CLOSED', 'DRAFT']);
    });

    it('deve buscar só eventos do circuito informado', async () => {
      prismaMock.event.findMany.mockResolvedValue([]);

      await service.findCurrent(circuitId, buildUser(), now);

      expect(currentEventQuery().where).toEqual(expect.objectContaining({ circuitId }));
    });

    it('deve lançar NotFoundException quando o circuito não existe', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(null);

      await expect(service.findCurrent(circuitId, buildUser(), now)).rejects.toThrow(NotFoundException);
    });
  });

  // ── findOne ───────────────────────────────────────────────────
  describe('findOne', () => {
    it('deve retornar o evento com dias', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildPrismaEventWithDays() as never);

      const result = await service.findOne(eventId, buildUser());

      expect(result.id).toBe(eventId);
      expect(result.days).toHaveLength(1);
      expect(result.days[0]!.label).toBe('Dia 1 - Sexta-feira');
    });

    it('deve lançar NotFoundException quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await expect(service.findOne('id-inexistente', buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar ForbiddenException quando circuitId do usuário não coincide', async () => {
      const event = buildPrismaEventWithDays();
      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(service.findOne(event.id, buildUser({ circuitId: 'outro-circuito' }))).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  // ── update ────────────────────────────────────────────────────
  describe('update', () => {
    it('deve permitir todos os campos editáveis em DRAFT', async () => {
      const event = buildPrismaEvent({ status: 'DRAFT' });
      const updated = buildPrismaEvent({ status: 'DRAFT', title: 'Novo Título' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.event.update.mockResolvedValue(updated as never);

      const result = await service.update(eventId, { title: 'Novo Título' }, buildUser());

      expect(result.title).toBe('Novo Título');
    });

    it('deve permitir campos editáveis em OPEN', async () => {
      const event = buildPrismaEvent({ status: 'OPEN' });
      const updated = buildPrismaEvent({ status: 'OPEN', title: 'Novo Título' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.event.update.mockResolvedValue(updated as never);

      const result = await service.update(eventId, { title: 'Novo Título' }, buildUser());

      expect(result.title).toBe('Novo Título');
    });

    it('deve permitir apenas observations em CLOSED', async () => {
      const event = buildPrismaEvent({ status: 'CLOSED' });
      const updated = buildPrismaEvent({ status: 'CLOSED', observations: 'Nota atualizada' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.event.update.mockResolvedValue(updated as never);

      const result = await service.update(eventId, { observations: 'Nota atualizada' }, buildUser());

      expect(result.observations).toBe('Nota atualizada');
    });

    it('deve rejeitar qualquer campo em FINISHED', async () => {
      const event = buildPrismaEvent({ status: 'FINISHED' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(service.update(eventId, { title: 'Teste' }, buildUser())).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve permitir CIRCUIT_COORDINATOR editar registrationDeadline em OPEN', async () => {
      const event = buildPrismaEvent({ status: 'OPEN' });
      const updated = buildPrismaEvent({ status: 'OPEN' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.event.update.mockResolvedValue(updated as never);

      await expect(service.update(eventId, { registrationDeadline: '2026-08-01' }, buildUser())).resolves.toBeDefined();
    });

    it('deve gravar os prazos editados no fim do dia em São Paulo', async () => {
      const event = buildPrismaEvent({ status: 'OPEN' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.event.update.mockResolvedValue(event as never);

      await service.update(eventId, { registrationDeadline: '2026-10-12', paymentDeadline: '2026-10-19' }, buildUser());

      expect(prismaMock.event.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: eventId },
          data: {
            registrationDeadline: new Date('2026-10-13T02:59:59.999Z'),
            paymentDeadline: new Date('2026-10-20T02:59:59.999Z'),
          },
        }),
      );
    });

    it('deve rejeitar CIRCUIT_ASSISTANT de editar registrationDeadline em OPEN', async () => {
      const event = buildPrismaEvent({ status: 'OPEN' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(
        service.update(eventId, { registrationDeadline: '2026-08-01' }, buildUser({ role: 'CIRCUIT_ASSISTANT' })),
      ).rejects.toThrow(ForbiddenException);
    });

    it('deve permitir CIRCUIT_COORDINATOR editar paymentDeadline em OPEN', async () => {
      const event = buildPrismaEvent({ status: 'OPEN' });
      const updated = buildPrismaEvent({ status: 'OPEN' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.event.update.mockResolvedValue(updated as never);

      await expect(service.update(eventId, { paymentDeadline: '2026-09-01' }, buildUser())).resolves.toBeDefined();
    });

    it('deve rejeitar CIRCUIT_ASSISTANT de editar paymentDeadline em OPEN', async () => {
      const event = buildPrismaEvent({ status: 'OPEN' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(
        service.update(eventId, { paymentDeadline: '2026-09-01' }, buildUser({ role: 'CIRCUIT_ASSISTANT' })),
      ).rejects.toThrow(ForbiddenException);
    });

    it('deve aceitar body vazio sem alterar campos', async () => {
      const event = buildPrismaEvent({ status: 'DRAFT' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.event.update.mockResolvedValue(event as never);

      const result = await service.update(eventId, {}, buildUser());

      expect(result).toBeDefined();
      expect(prismaMock.event.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: eventId },
          data: {},
        }),
      );
    });

    it('deve normalizar state para uppercase ao atualizar', async () => {
      const event = buildPrismaEvent({ status: 'DRAFT' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.event.update.mockResolvedValue(buildPrismaEvent({ state: 'RJ' }) as never);

      await service.update(eventId, { state: 'rj' }, buildUser());

      expect(prismaMock.event.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ state: 'RJ' }),
        }),
      );
    });

    it('deve lançar NotFoundException quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await expect(service.update('id-inexistente', { title: 'Teste' }, buildUser())).rejects.toThrow(
        NotFoundException,
      );
    });

    it('deve lançar ForbiddenException quando circuitId do usuário não coincide', async () => {
      const event = buildPrismaEvent();
      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(
        service.update(event.id, { title: 'Teste' }, buildUser({ circuitId: 'outro-circuito' })),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  // ── transitionStatus ──────────────────────────────────────────
  describe('transitionStatus', () => {
    it('deve transicionar DRAFT → OPEN com dias ativos', async () => {
      const event = buildPrismaEventWithDays({ status: 'DRAFT' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.event.update.mockResolvedValue(buildPrismaEvent({ status: 'OPEN' }) as never);

      const result = await service.transitionStatus(eventId, { status: 'OPEN' }, buildUser());

      expect(result.status).toBe('OPEN');
    });

    it('deve transicionar OPEN → CLOSED', async () => {
      const event = buildPrismaEventWithDays({ status: 'OPEN' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.event.update.mockResolvedValue(buildPrismaEvent({ status: 'CLOSED' }) as never);

      const result = await service.transitionStatus(eventId, { status: 'CLOSED' }, buildUser());

      expect(result.status).toBe('CLOSED');
    });

    it('deve transicionar CLOSED → FINISHED', async () => {
      const event = buildPrismaEventWithDays({ status: 'CLOSED' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.event.update.mockResolvedValue(buildPrismaEvent({ status: 'FINISHED' }) as never);

      const result = await service.transitionStatus(eventId, { status: 'FINISHED' }, buildUser());

      expect(result.status).toBe('FINISHED');
    });

    it('deve gravar quando as inscrições abriram ao publicar o rascunho, e devolver na resposta', async () => {
      const publishedAt = new Date('2026-09-21T13:04:00Z');

      prismaMock.event.findUnique.mockResolvedValue(buildPrismaEventWithDays({ status: 'DRAFT' }) as never);
      prismaMock.event.update.mockResolvedValue(buildPrismaEvent({ status: 'OPEN', publishedAt }) as never);

      const result = await service.transitionStatus(eventId, { status: 'OPEN' }, buildUser());

      expect(prismaMock.event.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: eventId, status: 'DRAFT' },
          data: { status: 'OPEN', publishedAt: expect.any(Date) },
        }),
      );
      expect(result.publishedAt).toEqual(publishedAt);
    });

    it('deve gravar quando as inscrições encerraram ao encerrar antes do prazo', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildPrismaEventWithDays({ status: 'OPEN' }) as never);
      prismaMock.event.update.mockResolvedValue(buildPrismaEvent({ status: 'CLOSED' }) as never);

      await service.transitionStatus(eventId, { status: 'CLOSED' }, buildUser());

      expect(prismaMock.event.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: eventId, status: 'OPEN' },
          data: { status: 'CLOSED', registrationClosedAt: expect.any(Date) },
        }),
      );
    });

    it('não deve mexer nos marcos das inscrições ao finalizar', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildPrismaEventWithDays({ status: 'CLOSED' }) as never);
      prismaMock.event.update.mockResolvedValue(buildPrismaEvent({ status: 'FINISHED' }) as never);

      await service.transitionStatus(eventId, { status: 'FINISHED' }, buildUser());

      expect(prismaMock.event.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: eventId, status: 'CLOSED' },
          data: { status: 'FINISHED' },
        }),
      );
    });

    it('deve rejeitar transição inválida DRAFT → CLOSED', async () => {
      const event = buildPrismaEventWithDays({ status: 'DRAFT' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(service.transitionStatus(eventId, { status: 'CLOSED' }, buildUser())).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve rejeitar regressão OPEN → DRAFT', async () => {
      const event = buildPrismaEventWithDays({ status: 'OPEN' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(service.transitionStatus(eventId, { status: 'DRAFT' }, buildUser())).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve reabrir as inscrições antes do prazo, apagando a data do encerramento', async () => {
      const futureDeadline = new Date(Date.now() + 7 * 86_400_000);

      prismaMock.event.findUnique.mockResolvedValue(
        buildPrismaEventWithDays({ status: 'CLOSED', registrationDeadline: futureDeadline }) as never,
      );
      prismaMock.event.count.mockResolvedValue(1);
      prismaMock.event.update.mockResolvedValue(buildPrismaEvent({ status: 'OPEN' }) as never);

      const result = await service.transitionStatus(eventId, { status: 'OPEN' }, buildUser());

      expect(result.status).toBe('OPEN');
      expect(prismaMock.event.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: eventId, status: 'CLOSED' },
          data: { status: 'OPEN', registrationClosedAt: null },
        }),
      );
    });

    it('deve recusar reabrir as inscrições de um evento que já terminou (422), mesmo antes do prazo', async () => {
      const futureDeadline = new Date(Date.now() + 7 * 86_400_000);

      prismaMock.event.findUnique.mockResolvedValue(
        buildPrismaEventWithDays({ status: 'CLOSED', registrationDeadline: futureDeadline }) as never,
      );
      prismaMock.event.count.mockResolvedValue(0);

      await expect(service.transitionStatus(eventId, { status: 'OPEN' }, buildUser())).rejects.toThrow(
        new UnprocessableEntityException('O evento já terminou: não é possível reabrir as inscrições'),
      );
      expect(prismaMock.event.count).toHaveBeenCalledWith({
        where: { id: eventId, eventDays: { some: { date: { gte: expect.any(Date) } } } },
      });
      expect(prismaMock.event.update).not.toHaveBeenCalled();
    });

    it('deve responder 409 quando o status mudou entre a leitura e a gravação, sem sobrescrever', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildPrismaEventWithDays({ status: 'OPEN' }) as never);
      prismaMock.event.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Record to update not found', { code: 'P2025', clientVersion: '7' }),
      );

      await expect(service.transitionStatus(eventId, { status: 'CLOSED' }, buildUser())).rejects.toThrow(
        new ConflictException('O status do evento mudou nesse meio-tempo. Confira o evento e tente de novo.'),
      );
      expect(prismaMock.event.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: eventId, status: 'OPEN' } }),
      );
    });

    it('deve recusar reabrir as inscrições depois do prazo (422), sem gravar nada', async () => {
      const pastDeadline = new Date(Date.now() - 86_400_000);

      prismaMock.event.findUnique.mockResolvedValue(
        buildPrismaEventWithDays({ status: 'CLOSED', registrationDeadline: pastDeadline }) as never,
      );

      await expect(service.transitionStatus(eventId, { status: 'OPEN' }, buildUser())).rejects.toThrow(
        new UnprocessableEntityException('O prazo de inscrição já passou: não é possível reabrir as inscrições'),
      );
      expect(prismaMock.event.update).not.toHaveBeenCalled();
    });

    it('deve rejeitar qualquer transição a partir de FINISHED', async () => {
      const event = buildPrismaEventWithDays({ status: 'FINISHED' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(service.transitionStatus(eventId, { status: 'OPEN' }, buildUser())).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve rejeitar DRAFT → OPEN sem dias ativos, sem gravar a publicação', async () => {
      const event = buildPrismaEventWithDays({ status: 'DRAFT' }, [buildEventDay({ status: 'CANCELLED' })]);

      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(service.transitionStatus(eventId, { status: 'OPEN' }, buildUser())).rejects.toThrow(
        UnprocessableEntityException,
      );
      expect(prismaMock.event.update).not.toHaveBeenCalled();
    });

    it('deve lançar NotFoundException quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await expect(service.transitionStatus('id-inexistente', { status: 'OPEN' }, buildUser())).rejects.toThrow(
        NotFoundException,
      );
    });

    it('deve lançar ForbiddenException quando circuitId do usuário não coincide', async () => {
      const event = buildPrismaEventWithDays();
      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(
        service.transitionStatus(event.id, { status: 'OPEN' }, buildUser({ circuitId: 'outro-circuito' })),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  // ── cancel ──────────────────────────────────────────────────
  describe('cancel', () => {
    it('deve cancelar evento em OPEN com cascata em dias e congregações', async () => {
      const event = buildPrismaEvent({ status: 'OPEN' });
      const cancelledEvent = buildPrismaEvent({ status: 'CANCELLED' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.event.update.mockResolvedValue(cancelledEvent as never);

      const result = await service.cancel(eventId, buildUser());

      expect(result.status).toBe('CANCELLED');
      expect(prismaMock.$transaction).toHaveBeenCalled();
      expect(prismaMock.eventPassengerDay.updateMany).toHaveBeenCalledWith({
        where: { eventDay: { eventId }, busId: { not: null } },
        data: { busId: null, seatNumber: null },
      });
    });

    it('deve ser idempotente quando evento já está CANCELLED', async () => {
      const event = buildPrismaEvent({ status: 'CANCELLED' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);

      const result = await service.cancel(eventId, buildUser());

      expect(result.status).toBe('CANCELLED');
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it('deve rejeitar cancelamento de evento em DRAFT', async () => {
      const event = buildPrismaEvent({ status: 'DRAFT' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(service.cancel(eventId, buildUser())).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve rejeitar cancelamento de evento em CLOSED', async () => {
      const event = buildPrismaEvent({ status: 'CLOSED' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(service.cancel(eventId, buildUser())).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve rejeitar cancelamento de evento em FINISHED', async () => {
      const event = buildPrismaEvent({ status: 'FINISHED' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(service.cancel(eventId, buildUser())).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve lançar NotFoundException quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await expect(service.cancel('id-inexistente', buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar ConflictException quando o status muda depois da leitura', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildPrismaEvent({ status: 'OPEN' }) as never);
      prismaMock.event.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('não encontrado', { code: 'P2025', clientVersion: '7' }),
      );

      await expect(service.cancel(eventId, buildUser())).rejects.toThrow(ConflictException);
    });

    it('deve usar $transaction para atomicidade', async () => {
      const event = buildPrismaEvent({ status: 'OPEN' });
      const cancelledEvent = buildPrismaEvent({ status: 'CANCELLED' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.event.update.mockResolvedValue(cancelledEvent as never);

      await service.cancel(eventId, buildUser());

      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
      expect(prismaMock.event.update).toHaveBeenCalled();
      expect(prismaMock.eventDay.updateMany).toHaveBeenCalled();
      expect(prismaMock.congregationEventStatus.updateMany).toHaveBeenCalled();
    });

    it('deve lançar ForbiddenException quando circuitId do usuário não coincide', async () => {
      const event = buildPrismaEvent({ status: 'OPEN' });
      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(service.cancel(event.id, buildUser({ circuitId: 'outro-circuito' }))).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  // ── remove ────────────────────────────────────────────────────
  describe('remove', () => {
    beforeEach(() => {
      prismaMock.$transaction.mockImplementation((callback: unknown) =>
        (callback as (tx: unknown) => Promise<unknown>)(prismaMock),
      );
    });

    it('deve recusar quando o evento foi publicado depois da primeira leitura', async () => {
      prismaMock.event.findUnique
        .mockResolvedValueOnce(buildPrismaEvent({ status: 'DRAFT' }) as never)
        .mockResolvedValueOnce(buildPrismaEvent({ status: 'OPEN' }) as never);

      await expect(service.remove(eventId, buildUser())).rejects.toThrow(UnprocessableEntityException);
      expect(prismaMock.event.delete).not.toHaveBeenCalled();
    });

    it('deve remover evento em DRAFT', async () => {
      const event = buildPrismaEvent({ status: 'DRAFT' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.event.delete.mockResolvedValue(event as never);

      await service.remove(eventId, buildUser());

      expect(prismaMock.event.delete).toHaveBeenCalledWith({ where: { id: eventId } });
    });

    it('deve rejeitar remoção de evento que não está em DRAFT', async () => {
      const event = buildPrismaEvent({ status: 'OPEN' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(service.remove(eventId, buildUser())).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve lançar NotFoundException quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await expect(service.remove('id-inexistente', buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar ForbiddenException quando circuitId do usuário não coincide', async () => {
      const event = buildPrismaEvent({ status: 'DRAFT' });
      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(service.remove(event.id, buildUser({ circuitId: 'outro-circuito' }))).rejects.toThrow(
        ForbiddenException,
      );
    });
  });
  describe('metadados de cancelamento', () => {
    it('grava data e autor e retorna somente id e nome do autor', async () => {
      const cancelledAt = new Date('2026-10-08T15:00:00Z');
      const cancelledBy = { id: userId, name: 'Marcos Oliveira' };
      prismaMock.event.findUnique.mockResolvedValue(buildPrismaEvent({ status: 'OPEN' }) as never);
      prismaMock.event.update.mockResolvedValue(
        buildPrismaEvent({ status: 'CANCELLED', cancelledAt, cancelledBy }) as never,
      );
      const result = await service.cancel(eventId, buildUser());
      expect(prismaMock.event.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: 'CANCELLED', cancelledAt: expect.any(Date), cancelledById: userId },
        }),
      );
      expect(result).toMatchObject({ cancelledAt, cancelledBy });
    });
    it('preserva data e autor em cancelamento idempotente', async () => {
      const cancelledAt = new Date('2026-10-08T15:00:00Z');
      const cancelledBy = { id: 'original', name: 'Marcos Oliveira' };
      prismaMock.event.findUnique.mockResolvedValue(
        buildPrismaEvent({ status: 'CANCELLED', cancelledAt, cancelledBy }) as never,
      );
      expect(await service.cancel(eventId, buildUser())).toMatchObject({ cancelledAt, cancelledBy });
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });
    it('mantém null para eventos legados', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildPrismaEvent({ status: 'CANCELLED' }) as never);
      expect(await service.cancel(eventId, buildUser())).toMatchObject({ cancelledAt: null, cancelledBy: null });
    });
  });
  describe('duplicate', () => {
    it.each(['DRAFT', 'OPEN', 'CLOSED', 'FINISHED', 'CANCELLED'])(
      'duplica evento %s preservando configuração e datas antigas num novo rascunho',
      async (status) => {
        const source = buildPrismaEventWithDays(
          {
            status,
            createdById: 'autor-original',
            observations: 'Orientação original',
            publishedAt: new Date('2026-01-01T00:00:00Z'),
            registrationClosedAt: new Date('2026-02-01T00:00:00Z'),
            cancelledAt: new Date('2026-03-01T00:00:00Z'),
            cancelledById: 'autor-original',
            cancelledBy: { id: 'autor-original', name: 'Autor original' },
          },
          [buildEventDay({ status: 'CANCELLED' }), buildEventDay({ id: 'dia-original-2', dayNumber: 2 })],
        );
        const copiedDays = source.eventDays.map((day, index) => ({
          ...day,
          id: `dia-novo-${index}`,
          eventId: 'evento-novo',
          status: 'ACTIVE',
        }));
        const duplicated = buildPrismaEventWithDays(
          { id: 'evento-novo', observations: source.observations },
          copiedDays,
        );
        prismaMock.event.findFirst.mockResolvedValue(source as never);
        prismaMock.event.create.mockResolvedValue(duplicated as never);

        const result = await service.duplicate(eventId, buildUser());

        // A escrita tem lista explícita: nenhuma relação operacional ou identificador de origem entra na cópia.
        expect(prismaMock.event.create).toHaveBeenCalledWith({
          data: {
            title: source.title,
            type: source.type,
            ticketPrice: source.ticketPrice,
            status: 'DRAFT',
            allCongregations: true,
            registrationDeadline: source.registrationDeadline,
            paymentDeadline: source.paymentDeadline,
            venue: source.venue,
            address: source.address,
            city: source.city,
            state: source.state,
            observations: source.observations,
            circuitId,
            createdById: userId,
            publishedAt: null,
            registrationClosedAt: null,
            cancelledAt: null,
            cancelledById: null,
            eventDays: {
              create: source.eventDays.map((day) => ({
                dayNumber: day.dayNumber,
                date: day.date,
                label: day.label,
                departureTime: day.departureTime,
                returnTime: day.returnTime,
                status: 'ACTIVE',
              })),
            },
          },
          include: expect.objectContaining({
            cancelledBy: { select: { id: true, name: true } },
            eventDays: { orderBy: { dayNumber: 'asc' } },
          }),
        });
        expect(result).toMatchObject({
          id: 'evento-novo',
          status: 'DRAFT',
          createdById: userId,
          publishedAt: null,
          registrationClosedAt: null,
          cancelledAt: null,
          cancelledBy: null,
        });
        expect(result.days).toEqual(copiedDays);
        expect(result.days.map((day) => day.id)).not.toEqual(source.eventDays.map((day) => day.id));
        expect(result).not.toHaveProperty('eventPassengers');
        expect(result).not.toHaveProperty('payments');
        expect(result).not.toHaveProperty('expenses');
        expect(result).not.toHaveProperty('congregationEventStatus');
      },
    );

    it.each(['CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT'] as const)(
      'permite duplicar como %s e registra o autor atual',
      async (role) => {
        const user = buildUser({ role, sub: 'autor-da-copia' });
        prismaMock.event.findFirst.mockResolvedValue(buildPrismaEventWithDays() as never);
        prismaMock.event.create.mockResolvedValue(
          buildPrismaEventWithDays({ id: 'copia', createdById: user.sub }) as never,
        );

        const result = await service.duplicate(eventId, user);

        expect(result.createdById).toBe(user.sub);
        expect(auditMock.record).toHaveBeenCalledWith(prismaMock, {
          action: 'CREATE',
          entity: 'Event',
          entityId: 'copia',
          userId: user.sub,
          newValues: expect.objectContaining({ duplicatedFromEventId: eventId }),
        });
      },
    );

    it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'] as const)(
      'nega duplicação para %s antes de consultar dados',
      async (role) => {
        await expect(service.duplicate(eventId, buildUser({ role }))).rejects.toThrow(ForbiddenException);

        expect(prismaMock.event.findFirst).not.toHaveBeenCalled();
        expect(prismaMock.event.create).not.toHaveBeenCalled();
      },
    );

    it('retorna 404 para origem inexistente sem criar evento ou auditoria', async () => {
      prismaMock.event.findFirst.mockResolvedValue(null);

      await expect(service.duplicate(eventId, buildUser())).rejects.toThrow(NotFoundException);

      expect(prismaMock.event.create).not.toHaveBeenCalled();
      expect(auditMock.record).not.toHaveBeenCalled();
    });

    it('retorna 404 para origem existente em outro circuito sem revelar ou copiar seus dados', async () => {
      const source = buildPrismaEventWithDays({ circuitId: 'outro-circuito' });
      prismaMock.event.findFirst
        .calledWith(matches<Prisma.EventFindFirstArgs | undefined>((args) => args?.where?.circuitId === circuitId))
        .mockResolvedValue(null);
      prismaMock.event.findFirst
        .calledWith(matches<Prisma.EventFindFirstArgs | undefined>((args) => args?.where?.circuitId !== circuitId))
        .mockResolvedValue(source as never);

      await expect(service.duplicate(eventId, buildUser())).rejects.toThrow(NotFoundException);

      expect(prismaMock.event.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: eventId, circuitId } }),
      );
      expect(prismaMock.event.create).not.toHaveBeenCalled();
      expect(auditMock.record).not.toHaveBeenCalled();
    });

    it('preserva evento sem dias como rascunho sem criar dias fictícios', async () => {
      prismaMock.event.findFirst.mockResolvedValue(buildPrismaEventWithDays({}, []) as never);
      prismaMock.event.create.mockResolvedValue(buildPrismaEventWithDays({ id: 'copia' }, []) as never);

      expect((await service.duplicate(eventId, buildUser())).days).toEqual([]);
      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ eventDays: { create: [] } }) }),
      );
    });

    it('falha a duplicação quando a auditoria falha', async () => {
      prismaMock.event.findFirst.mockResolvedValue(buildPrismaEventWithDays() as never);
      prismaMock.event.create.mockResolvedValue(buildPrismaEventWithDays({ id: 'copia' }) as never);
      auditMock.record.mockRejectedValue(new Error('auditoria indisponível'));

      await expect(service.duplicate(eventId, buildUser())).rejects.toThrow('auditoria indisponível');
      expect(auditMock.record).toHaveBeenCalledTimes(1);
    });
  });

  // ── participação de congregações (SUC-102) ────────────────────
  describe('participação de congregações (SUC-102)', () => {
    const congA = '33333333-3333-4333-8333-333333333333';
    const congB = '44444444-4444-4444-8444-444444444444';

    it('cria evento com participação explícita deduplicada quando allCongregations é false', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findMany.mockResolvedValue([{ id: congA }, { id: congB }] as never);
      prismaMock.event.create.mockResolvedValue({
        ...buildPrismaEventWithDays(),
        allCongregations: false,
        participatingCongregations: [{ congregationId: congA }, { congregationId: congB }],
      } as never);

      const result = await service.create(circuitId, buildUser(), {
        ...buildCreateDto(),
        allCongregations: false,
        congregationIds: [congB, congA, congA],
      });

      expect(result.allCongregations).toBe(false);
      expect(result.congregationIds).toEqual([congA, congB]);
      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            allCongregations: false,
            participatingCongregations: {
              create: [{ congregationId: congB }, { congregationId: congA }],
            },
          }),
        }),
      );
    });

    it('infere allCongregations=false quando congregationIds vem preenchido sem flag explícita', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findMany.mockResolvedValue([{ id: congA }] as never);
      prismaMock.event.create.mockResolvedValue({
        ...buildPrismaEventWithDays(),
        allCongregations: false,
        participatingCongregations: [{ congregationId: congA }],
      } as never);

      const result = await service.create(circuitId, buildUser(), {
        ...buildCreateDto(),
        congregationIds: [congA],
      });

      expect(result.allCongregations).toBe(false);
      expect(result.congregationIds).toEqual([congA]);
    });

    it('oculta evento no findOne (404) para papel de congregação que não participa', async () => {
      prismaMock.event.findUnique.mockResolvedValue({
        ...buildPrismaEventWithDays({ status: 'OPEN' }),
        allCongregations: false,
        participatingCongregations: [{ congregationId: congB }],
      } as never);

      await expect(
        service.findOne(eventId, buildUser({ role: 'CONGREGATION_COORDINATOR', congregationId: congA })),
      ).rejects.toThrow(NotFoundException);
    });

    it('atualiza participação em OPEN via transação interativa com lock e limpa status órfãos', async () => {
      const existing = {
        ...buildPrismaEvent({ status: 'OPEN' }),
        allCongregations: false,
        participatingCongregations: [{ congregationId: congA }, { congregationId: congB }],
      };
      const updated = {
        ...buildPrismaEvent({ status: 'OPEN' }),
        allCongregations: false,
        participatingCongregations: [{ congregationId: congA }],
      };

      prismaMock.event.findUnique.mockResolvedValue(existing as never);
      prismaMock.$transaction.mockImplementation(async (cb: unknown) => {
        const tx = mockDeep<PrismaClientType>();
        tx.event.findUnique.mockResolvedValue(existing as never);
        tx.congregation.findMany.mockResolvedValue([{ id: congA }] as never);
        tx.eventPassenger.findMany.mockResolvedValue([]);
        tx.eventCongregation.deleteMany.mockResolvedValue({ count: 2 });
        tx.eventCongregation.createMany.mockResolvedValue({ count: 1 });
        tx.congregationEventStatus.deleteMany.mockResolvedValue({ count: 1 });
        tx.event.update.mockResolvedValue(updated as never);
        return (cb as (client: PrismaClientType) => Promise<unknown>)(tx);
      });

      const result = await service.update(eventId, { allCongregations: false, congregationIds: [congA] }, buildUser());

      expect(result.allCongregations).toBe(false);
      expect(result.congregationIds).toEqual([congA]);
      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    });

    it('rejeita create com congregationIds vazio sem allCongregations (alinhado ao update)', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());

      await expect(
        service.create(circuitId, buildUser(), { ...buildCreateDto(), congregationIds: [] }),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('rejeita transição DRAFT → OPEN quando nenhuma congregação participante segue ativa', async () => {
      prismaMock.event.findUnique.mockResolvedValue({
        ...buildPrismaEventWithDays({ status: 'DRAFT' }),
        allCongregations: false,
        participatingCongregations: [{ congregationId: congA }],
      } as never);
      prismaMock.congregation.count.mockResolvedValue(0);

      await expect(service.transitionStatus(eventId, { status: 'OPEN' }, buildUser())).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('duplica evento com participação explícita preservando apenas congregações ativas', async () => {
      const source = {
        ...buildPrismaEventWithDays(),
        allCongregations: false,
        participatingCongregations: [{ congregationId: congA }, { congregationId: congB }],
      };
      prismaMock.event.findFirst.mockResolvedValue(source as never);
      prismaMock.congregation.findMany.mockResolvedValue([{ id: congA }] as never);
      prismaMock.event.create.mockResolvedValue({
        ...buildPrismaEventWithDays({ id: 'copia' }),
        allCongregations: false,
        participatingCongregations: [{ congregationId: congA }],
      } as never);

      const result = await service.duplicate(eventId, buildUser());

      expect(result.allCongregations).toBe(false);
      expect(result.congregationIds).toEqual([congA]);
      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            allCongregations: false,
            participatingCongregations: { create: [{ congregationId: congA }] },
          }),
        }),
      );
    });
  });
});
