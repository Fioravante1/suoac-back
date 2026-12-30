import {
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import { AuditLogService } from '../audit-log/audit-log.service';
import { SeatAllocationService } from '../buses/seat-allocation.service';
import { EncryptionService } from '../common/encryption/encryption.service';
import { PdfService } from '../common/pdf/pdf.service';
import { XlsxService } from '../common/xlsx/xlsx.service';
import { CongregationEventStatusService } from '../congregation-event-status/congregation-event-status.service';
import type { PrismaClient as PrismaClientType } from '../generated/prisma/client';
import { PassengersService } from '../passengers/passengers.service';
import { PrismaService } from '../prisma/prisma.service';
import { EventPassengerQueryDto } from './dto/event-passenger-query.dto';
import { EventPassengersService } from './event-passengers.service';

// ── Types ────────────────────────────────────────────────────────
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';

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
  title: string;
  type: string;
  ticketPrice: unknown;
  status: string;
  registrationDeadline: Date;
  paymentDeadline: Date;
  venue: string;
  address: string;
  city: string;
  state: string;
  observations: string | null;
  circuitId: string;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
  eventDays: PrismaEventDay[];
}

interface PrismaPassenger {
  id: string;
  name: string;
  rgEncrypted: string;
  rgHash: string;
  phone: string | null;
  observations: string | null;
  congregationId: string;
  createdAt: Date;
  updatedAt: Date;
  congregation: { circuitId: string };
}

interface PrismaEventPassengerDay {
  id: string;
  checkedIn: boolean;
  checkedInAt: Date | null;
  eventPassengerId: string;
  eventDayId: string;
  eventDay: { dayNumber: number; date: Date; label: string };
  busId: string | null;
  seatNumber: number | null;
  bus: { number: number } | null;
}

interface PrismaEventPassenger {
  id: string;
  totalAmount: unknown;
  paidAmount: unknown;
  paymentStatus: string;
  exemptionReason: string | null;
  observations: string | null;
  eventId: string;
  passengerId: string;
  congregationId: string;
  registeredById: string;
  createdAt: Date;
  updatedAt: Date;
  passenger: PrismaPassenger;
  congregation: { name: string };
  eventPassengerDays: PrismaEventPassengerDay[];
}

// ── Constants ────────────────────────────────────────────────────
const EVENT_ID = 'e1e2e3e4-0000-0000-0000-000000000001';
const PASSENGER_ID = 'p1p2p3p4-0000-0000-0000-000000000001';
const CONGREGATION_ID = 'c1c2c3c4-0000-0000-0000-000000000001';
const USER_ID = 'u1u2u3u4-0000-0000-0000-000000000001';
const EP_ID = 'ep1ep2e3-0000-0000-0000-000000000001';
const DAY_ID_1 = 'd1d2d3d4-0000-0000-0000-000000000001';
const DAY_ID_2 = 'd1d2d3d4-0000-0000-0000-000000000002';
const DAY_ID_3 = 'd1d2d3d4-0000-0000-0000-000000000003';
const RG_HASH = 'a'.repeat(64);
const ENCRYPTED_RG = 'base64-encrypted-rg';
const DECRYPTED_RG = '12345678X';

const PAYMENT_ID = 'pay00000-0000-0000-0000-000000000001';

const FUTURE_DEADLINE = new Date('2099-12-31T23:59:59Z');
const PAST_DEADLINE = new Date('2020-01-01T00:00:00Z');

// ── Helpers ──────────────────────────────────────────────────────
function buildUser(overrides: Partial<JwtPayload> = {}): JwtPayload {
  return {
    sub: overrides.sub ?? USER_ID,
    email: overrides.email ?? 'user@test.com',
    role: overrides.role ?? 'CONGREGATION_COORDINATOR',
    circuitId: overrides.circuitId ?? 'circuit-1',
    congregationId: overrides.congregationId !== undefined ? overrides.congregationId : CONGREGATION_ID,
  };
}

function buildEventDay(overrides: Partial<PrismaEventDay> = {}): PrismaEventDay {
  return {
    id: overrides.id ?? DAY_ID_1,
    dayNumber: overrides.dayNumber ?? 1,
    date: overrides.date ?? new Date('2026-06-01'),
    label: overrides.label ?? 'Dia 1 - Sábado',
    departureTime: overrides.departureTime ?? '06:00',
    returnTime: overrides.returnTime ?? '22:00',
    status: overrides.status ?? 'ACTIVE',
    eventId: overrides.eventId ?? EVENT_ID,
  };
}

function buildEvent(overrides: Partial<PrismaEvent> = {}): PrismaEvent {
  return {
    id: overrides.id ?? EVENT_ID,
    title: overrides.title ?? 'Assembleia de Circuito',
    type: overrides.type ?? 'ASSEMBLY',
    ticketPrice: overrides.ticketPrice ?? 25.0,
    status: overrides.status ?? 'OPEN',
    registrationDeadline: overrides.registrationDeadline ?? FUTURE_DEADLINE,
    paymentDeadline: overrides.paymentDeadline ?? FUTURE_DEADLINE,
    venue: overrides.venue ?? 'Salão',
    address: overrides.address ?? 'Rua A',
    city: overrides.city ?? 'São Paulo',
    state: overrides.state ?? 'SP',
    observations: overrides.observations ?? null,
    circuitId: overrides.circuitId ?? 'circuit-1',
    createdById: overrides.createdById ?? USER_ID,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    eventDays: overrides.eventDays ?? [buildEventDay()],
  };
}

function buildPassenger(overrides: Partial<PrismaPassenger> = {}): PrismaPassenger {
  return {
    id: overrides.id ?? PASSENGER_ID,
    name: overrides.name ?? 'João Silva',
    rgEncrypted: overrides.rgEncrypted ?? ENCRYPTED_RG,
    rgHash: overrides.rgHash ?? RG_HASH,
    phone: overrides.phone ?? '11999999999',
    observations: overrides.observations ?? null,
    congregationId: overrides.congregationId ?? CONGREGATION_ID,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    congregation: overrides.congregation ?? { circuitId: 'circuit-1' },
  };
}

function buildEventPassenger(overrides: Partial<PrismaEventPassenger> = {}): PrismaEventPassenger {
  return {
    id: overrides.id ?? EP_ID,
    totalAmount: overrides.totalAmount ?? 25.0,
    paidAmount: overrides.paidAmount ?? 0,
    paymentStatus: overrides.paymentStatus ?? 'PENDING',
    exemptionReason: overrides.exemptionReason ?? null,
    observations: overrides.observations ?? null,
    eventId: overrides.eventId ?? EVENT_ID,
    passengerId: overrides.passengerId ?? PASSENGER_ID,
    congregationId: overrides.congregationId ?? CONGREGATION_ID,
    registeredById: overrides.registeredById ?? USER_ID,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    passenger: overrides.passenger ?? buildPassenger(),
    congregation: overrides.congregation ?? { name: 'Congregação Cidade Popular' },
    eventPassengerDays: overrides.eventPassengerDays ?? [
      {
        id: 'epd-1',
        checkedIn: false,
        checkedInAt: null,
        eventPassengerId: EP_ID,
        eventDayId: DAY_ID_1,
        eventDay: { dayNumber: 1, date: new Date('2026-06-01'), label: 'Dia 1 - Sábado' },
        busId: null,
        seatNumber: null,
        bus: null,
      },
    ],
  };
}

// ── Test Suite ───────────────────────────────────────────────────
describe('EventPassengersService', () => {
  let service: EventPassengersService;
  let prismaMock: DeepMockProxy<PrismaClientType>;
  let encryptionMock: jest.Mocked<EncryptionService>;
  let passengersServiceMock: jest.Mocked<PassengersService>;
  let congregationEventStatusMock: jest.Mocked<CongregationEventStatusService>;
  let pdfServiceMock: jest.Mocked<PdfService>;
  let xlsxServiceMock: jest.Mocked<XlsxService>;
  let auditLogMock: { log: jest.Mock; buildCreateData: jest.Mock };
  let seatAllocationMock: { lockDays: jest.Mock; fillFreeSeats: jest.Mock };

  beforeEach(async () => {
    prismaMock = mockDeep<PrismaClientType>();
    prismaMock.$transaction.mockImplementation((fn: (tx: PrismaClientType) => Promise<unknown>) => fn(prismaMock));
    seatAllocationMock = {
      lockDays: jest.fn().mockResolvedValue(undefined),
      fillFreeSeats: jest.fn().mockResolvedValue(undefined),
    };
    encryptionMock = {
      encrypt: jest.fn().mockReturnValue(ENCRYPTED_RG),
      decrypt: jest.fn().mockReturnValue(DECRYPTED_RG),
      hash: jest.fn().mockReturnValue(RG_HASH),
    } as unknown as jest.Mocked<EncryptionService>;
    passengersServiceMock = {
      create: jest.fn(),
      findByCongregation: jest.fn(),
      search: jest.fn(),
      findOne: jest.fn(),
      update: jest.fn(),
      remove: jest.fn(),
    } as unknown as jest.Mocked<PassengersService>;
    congregationEventStatusMock = {
      findByEvent: jest.fn(),
      updateStatus: jest.fn(),
      ensureNotFinalized: jest.fn(),
    } as unknown as jest.Mocked<CongregationEventStatusService>;
    pdfServiceMock = {
      generatePassengerList: jest.fn().mockResolvedValue(Buffer.from('%PDF-fake')),
    } as unknown as jest.Mocked<PdfService>;
    xlsxServiceMock = {
      generatePassengerList: jest.fn().mockResolvedValue(Buffer.from('PK-fake')),
    } as unknown as jest.Mocked<XlsxService>;
    auditLogMock = {
      log: jest.fn().mockResolvedValue(undefined),
      buildCreateData: jest.fn().mockReturnValue({
        action: 'CREATE',
        entity: 'test',
        entityId: 'test-id',
        userId: USER_ID,
        details: {},
      }),
    };

    const module = await Test.createTestingModule({
      providers: [
        EventPassengersService,
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: EncryptionService, useValue: encryptionMock },
        { provide: PassengersService, useValue: passengersServiceMock },
        { provide: CongregationEventStatusService, useValue: congregationEventStatusMock },
        { provide: PdfService, useValue: pdfServiceMock },
        { provide: XlsxService, useValue: xlsxServiceMock },
        { provide: AuditLogService, useValue: auditLogMock },
        { provide: SeatAllocationService, useValue: seatAllocationMock },
      ],
    }).compile();

    service = module.get(EventPassengersService);
  });

  /** A inscrição criada é relida depois da alocação, já com as poltronas. */
  function mockEnrollment(enrollment: PrismaEventPassenger): void {
    prismaMock.eventPassenger.create.mockResolvedValue(enrollment as never);
    prismaMock.eventPassenger.findUniqueOrThrow.mockResolvedValue(enrollment as never);
  }

  // ── create ────────────────────────────────────────────────────
  describe('create', () => {
    it('deve inscrever passageiro existente com dados válidos (ASSEMBLY)', async () => {
      const user = buildUser();
      const event = buildEvent();
      const passenger = buildPassenger();
      const ep = buildEventPassenger();

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);
      mockEnrollment(ep);

      const result = await service.create(EVENT_ID, user, { passengerId: PASSENGER_ID });

      expect(result.id).toBe(EP_ID);
      expect(result.passenger.rg).toBe(DECRYPTED_RG);
      expect(result.totalAmount).toBe('25.00');
      expect(result.days).toHaveLength(1);
      expect(prismaMock.eventPassenger.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eventId: EVENT_ID,
            passengerId: PASSENGER_ID,
            congregationId: CONGREGATION_ID,
          }),
        }),
      );
    });

    it('deve auto-criar passageiro inline e inscrevê-lo', async () => {
      const user = buildUser();
      const event = buildEvent();
      const ep = buildEventPassenger();

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      passengersServiceMock.create.mockResolvedValue({
        id: PASSENGER_ID,
        name: 'João Silva',
        rg: DECRYPTED_RG,
        phone: '11999999999',
        observations: null,
        congregationId: CONGREGATION_ID,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      prismaMock.passenger.findUnique.mockResolvedValue(buildPassenger());
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);
      mockEnrollment(ep);

      const result = await service.create(EVENT_ID, user, {
        name: 'João Silva',
        rg: '12.345.678-X',
        phone: '11999999999',
      });

      expect(result.id).toBe(EP_ID);
      expect(passengersServiceMock.create).toHaveBeenCalledWith(
        CONGREGATION_ID,
        {
          name: 'João Silva',
          rg: '12.345.678-X',
          phone: '11999999999',
        },
        user,
      );
    });

    describe('passageiro novo, cadastrado na inscrição', () => {
      const inline = { name: 'João Silva', rg: '12.345.678-X', phone: '11999999999' };
      const circuitUser = (): JwtPayload => buildUser({ role: 'CIRCUIT_COORDINATOR', congregationId: null });

      function mockInlineCreation(congregationId: string): void {
        prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        passengersServiceMock.create.mockResolvedValue({
          id: PASSENGER_ID,
          name: 'João Silva',
          rg: DECRYPTED_RG,
          phone: '11999999999',
          observations: null,
          congregationId,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        prismaMock.passenger.findUnique.mockResolvedValue(buildPassenger({ congregationId }));
        prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
        prismaMock.eventPassenger.findFirst.mockResolvedValue(null);
        mockEnrollment(buildEventPassenger({ congregationId }));
      }

      it('deve cadastrar na congregação que o circuito escolheu e inscrever', async () => {
        const user = circuitUser();
        mockInlineCreation('other-congregation');

        await service.create(EVENT_ID, user, { ...inline, congregationId: 'other-congregation' });

        expect(passengersServiceMock.create).toHaveBeenCalledWith('other-congregation', inline, user);
        expect(prismaMock.eventPassenger.create).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ congregationId: 'other-congregation' }) }),
        );
      });

      it('deve exigir a congregação quando quem cadastra é do circuito e não tem congregação', async () => {
        prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);

        await expect(service.create(EVENT_ID, circuitUser(), inline)).rejects.toThrow(
          new UnprocessableEntityException('Informe a congregação do passageiro novo'),
        );
        expect(passengersServiceMock.create).not.toHaveBeenCalled();
      });

      it('deve usar a congregação do coordenador do circuito quando ele tem uma e não escolheu outra', async () => {
        const user = buildUser({ role: 'CIRCUIT_COORDINATOR', congregationId: CONGREGATION_ID });
        mockInlineCreation(CONGREGATION_ID);

        await service.create(EVENT_ID, user, inline);

        expect(passengersServiceMock.create).toHaveBeenCalledWith(CONGREGATION_ID, inline, user);
      });

      it('deve deixar o coordenador do circuito com congregação escolher outra do circuito', async () => {
        const user = buildUser({ role: 'CIRCUIT_COORDINATOR', congregationId: CONGREGATION_ID });
        mockInlineCreation('other-congregation');

        await service.create(EVENT_ID, user, { ...inline, congregationId: 'other-congregation' });

        expect(passengersServiceMock.create).toHaveBeenCalledWith('other-congregation', inline, user);
      });

      it('deve recusar congregação de outro circuito (403), sem inscrever', async () => {
        prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        passengersServiceMock.create.mockRejectedValue(new ForbiddenException('Acesso negado a outro circuito'));

        await expect(
          service.create(EVENT_ID, circuitUser(), { ...inline, congregationId: 'congregation-other-circuit' }),
        ).rejects.toThrow(ForbiddenException);
        expect(prismaMock.eventPassenger.create).not.toHaveBeenCalled();
      });

      it('deve recusar o papel da congregação cadastrando em outra congregação (403)', async () => {
        prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);

        await expect(
          service.create(EVENT_ID, buildUser(), { ...inline, congregationId: 'other-congregation' }),
        ).rejects.toThrow(ForbiddenException);
        expect(passengersServiceMock.create).not.toHaveBeenCalled();
      });

      it('deve aceitar o papel da congregação informando a própria congregação', async () => {
        const user = buildUser();
        mockInlineCreation(CONGREGATION_ID);

        await service.create(EVENT_ID, user, { ...inline, congregationId: CONGREGATION_ID });

        expect(passengersServiceMock.create).toHaveBeenCalledWith(CONGREGATION_ID, inline, user);
      });

      it('deve recusar o papel da congregação sem congregação vinculada (403)', async () => {
        prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);

        await expect(service.create(EVENT_ID, buildUser({ congregationId: null }), inline)).rejects.toThrow(
          ForbiddenException,
        );
        expect(passengersServiceMock.create).not.toHaveBeenCalled();
      });
    });

    it('deve auto-selecionar o único dia ACTIVE para ASSEMBLY (ignora dayIds)', async () => {
      const user = buildUser();
      const event = buildEvent();
      const ep = buildEventPassenger();

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(buildPassenger());
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);
      mockEnrollment(ep);

      await service.create(EVENT_ID, user, { passengerId: PASSENGER_ID, dayIds: ['random-id'] });

      expect(prismaMock.eventPassenger.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eventPassengerDays: { create: [{ eventDayId: DAY_ID_1 }] },
          }),
        }),
      );
    });

    it('deve calcular totalAmount como ticketPrice * dias selecionados', async () => {
      const user = buildUser();
      const event = buildEvent({
        type: 'REGIONAL_CONVENTION',
        ticketPrice: 30.0,
        eventDays: [
          buildEventDay({ id: DAY_ID_1 }),
          buildEventDay({ id: DAY_ID_2, dayNumber: 2 }),
          buildEventDay({ id: DAY_ID_3, dayNumber: 3 }),
        ],
      });
      const ep = buildEventPassenger({ totalAmount: 90.0 });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(buildPassenger());
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);
      mockEnrollment(ep);

      await service.create(EVENT_ID, user, {
        passengerId: PASSENGER_ID,
        dayIds: [DAY_ID_1, DAY_ID_2, DAY_ID_3],
      });

      expect(prismaMock.eventPassenger.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ totalAmount: '90.00' }),
        }),
      );
    });

    it('deve alocar as poltronas dos dias e devolvê-las, com null no dia sem vaga', async () => {
      const [day] = buildEventPassenger().eventPassengerDays as [PrismaEventPassengerDay];
      prismaMock.event.findUnique.mockResolvedValue(
        buildEvent({
          type: 'REGIONAL_CONVENTION',
          eventDays: [buildEventDay({ id: DAY_ID_1 }), buildEventDay({ id: DAY_ID_2, dayNumber: 2 })],
        }) as never,
      );
      prismaMock.passenger.findUnique.mockResolvedValue(buildPassenger());
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);
      mockEnrollment(
        buildEventPassenger({
          eventPassengerDays: [
            { ...day, busId: 'bus-1', seatNumber: 7, bus: { number: 2 } },
            { ...day, id: 'epd-2', eventDayId: DAY_ID_2 },
          ],
        }),
      );

      const result = await service.create(EVENT_ID, buildUser(), {
        passengerId: PASSENGER_ID,
        dayIds: [DAY_ID_1, DAY_ID_2],
      });

      expect(seatAllocationMock.fillFreeSeats).toHaveBeenCalledWith(
        prismaMock,
        [DAY_ID_1, DAY_ID_2],
        'REGISTRATION',
        USER_ID,
      );
      expect(result.days.map(({ seat }) => seat)).toEqual([{ busId: 'bus-1', busNumber: 2, seatNumber: 7 }, null]);
    });

    it('deve recusar quando o evento deixou de estar aberto antes da trava', async () => {
      prismaMock.event.findUnique
        .mockResolvedValueOnce(buildEvent() as never)
        .mockResolvedValueOnce(buildEvent({ status: 'CANCELLED' }) as never);
      prismaMock.passenger.findUnique.mockResolvedValue(buildPassenger());
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);

      await expect(service.create(EVENT_ID, buildUser(), { passengerId: PASSENGER_ID })).rejects.toThrow(
        UnprocessableEntityException,
      );
      expect(prismaMock.eventPassenger.create).not.toHaveBeenCalled();
    });

    it('deve definir paymentStatus como EXEMPT quando exemptionReason é enviado', async () => {
      const user = buildUser();
      const event = buildEvent();
      const ep = buildEventPassenger({ paymentStatus: 'EXEMPT', exemptionReason: 'Pioneiro regular' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(buildPassenger());
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);
      mockEnrollment(ep);

      const result = await service.create(EVENT_ID, user, {
        passengerId: PASSENGER_ID,
        exemptionReason: 'Pioneiro regular',
      });

      expect(result.paymentStatus).toBe('EXEMPT');
      expect(prismaMock.eventPassenger.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            paymentStatus: 'EXEMPT',
            exemptionReason: 'Pioneiro regular',
          }),
        }),
      );
    });

    it('deve lançar NotFoundException quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await expect(service.create(EVENT_ID, buildUser(), { passengerId: PASSENGER_ID })).rejects.toThrow(
        NotFoundException,
      );
    });

    it('deve lançar UnprocessableEntityException quando o evento não está OPEN', async () => {
      const event = buildEvent({ status: 'DRAFT' });
      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(service.create(EVENT_ID, buildUser(), { passengerId: PASSENGER_ID })).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve lançar UnprocessableEntityException quando prazo expirou para role de congregação', async () => {
      const event = buildEvent({ registrationDeadline: PAST_DEADLINE });
      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(
        service.create(EVENT_ID, buildUser({ role: 'CONGREGATION_COORDINATOR' }), { passengerId: PASSENGER_ID }),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve permitir inscrição após prazo para role de circuito', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      const event = buildEvent({ registrationDeadline: PAST_DEADLINE });
      const passenger = buildPassenger();
      const ep = buildEventPassenger();

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);
      mockEnrollment(ep);

      const result = await service.create(EVENT_ID, user, { passengerId: PASSENGER_ID });

      expect(result.id).toBe(EP_ID);
    });

    it('deve lançar ConflictException quando passageiro já inscrito no evento', async () => {
      const user = buildUser();
      const event = buildEvent();
      const passenger = buildPassenger();

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);
      prismaMock.eventPassenger.findUnique.mockResolvedValue(buildEventPassenger() as never);

      await expect(service.create(EVENT_ID, user, { passengerId: PASSENGER_ID })).rejects.toThrow(ConflictException);
    });

    it('deve lançar ConflictException quando RG duplicado cross-congregation', async () => {
      const user = buildUser();
      const event = buildEvent();
      const passenger = buildPassenger();

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(
        buildEventPassenger({ passengerId: 'other-passenger' }) as never,
      );

      await expect(service.create(EVENT_ID, user, { passengerId: PASSENGER_ID })).rejects.toThrow(ConflictException);
    });

    describe('conferência repetida com o evento travado', () => {
      beforeEach(() => {
        prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
        prismaMock.passenger.findUnique.mockResolvedValue(buildPassenger());
        prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
        prismaMock.eventPassenger.findFirst.mockResolvedValue(null);
        mockEnrollment(buildEventPassenger());
      });

      it('deve recusar o RG que outra congregação inscreveu enquanto esperava a trava', async () => {
        prismaMock.eventPassenger.findFirst
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(buildEventPassenger({ passengerId: 'other-passenger' }) as never);

        await expect(service.create(EVENT_ID, buildUser(), { passengerId: PASSENGER_ID })).rejects.toThrow(
          'Já existe um passageiro com este RG inscrito neste evento',
        );
        expect(seatAllocationMock.lockDays).not.toHaveBeenCalled();
        expect(prismaMock.eventPassenger.create).not.toHaveBeenCalled();
      });

      it('deve recusar a pessoa inscrita enquanto esperava a trava', async () => {
        prismaMock.eventPassenger.findUnique
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(buildEventPassenger() as never);

        await expect(service.create(EVENT_ID, buildUser(), { passengerId: PASSENGER_ID })).rejects.toThrow(
          'Passageiro já inscrito neste evento',
        );
        expect(prismaMock.eventPassenger.create).not.toHaveBeenCalled();
      });

      it('deve conferir o RG atual do cadastro, e não o lido antes da trava', async () => {
        prismaMock.passenger.findUnique
          .mockResolvedValueOnce(buildPassenger())
          .mockResolvedValueOnce({ rgHash: 'hash-corrigido' } as never);

        await service.create(EVENT_ID, buildUser(), { passengerId: PASSENGER_ID });

        expect(prismaMock.eventPassenger.findFirst).toHaveBeenLastCalledWith({
          where: {
            eventId: EVENT_ID,
            passenger: { rgHash: 'hash-corrigido' },
            NOT: { passengerId: PASSENGER_ID },
          },
        });
      });

      it('deve lançar NotFoundException quando o cadastro some enquanto esperava a trava', async () => {
        prismaMock.passenger.findUnique.mockResolvedValueOnce(buildPassenger()).mockResolvedValueOnce(null);

        await expect(service.create(EVENT_ID, buildUser(), { passengerId: PASSENGER_ID })).rejects.toThrow(
          NotFoundException,
        );
      });

      it('deve travar o evento com exclusividade antes de reler a inscrição, e os dias depois', async () => {
        await service.create(EVENT_ID, buildUser(), { passengerId: PASSENGER_ID });

        const [lockCall] = prismaMock.$queryRaw.mock.calls;
        const [lockEventOrder] = prismaMock.$queryRaw.mock.invocationCallOrder;
        const lastReadOrder = prismaMock.eventPassenger.findFirst.mock.invocationCallOrder.at(-1);
        const [lockDaysOrder] = seatAllocationMock.lockDays.mock.invocationCallOrder;

        expect((lockCall?.[0] as TemplateStringsArray).join('')).toContain('FOR UPDATE');
        expect(lockEventOrder).toBeLessThan(lastReadOrder!);
        expect(lastReadOrder).toBeLessThan(lockDaysOrder!);
      });
    });

    it('deve lançar NotFoundException quando passengerId não existe', async () => {
      const user = buildUser();
      const event = buildEvent();

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(null);

      await expect(service.create(EVENT_ID, user, { passengerId: 'non-existent' })).rejects.toThrow(NotFoundException);
    });

    it('deve lançar ForbiddenException quando congregação do passageiro é diferente', async () => {
      const user = buildUser({ congregationId: 'other-congregation' });
      const event = buildEvent();
      const passenger = buildPassenger({ congregationId: CONGREGATION_ID });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);

      await expect(service.create(EVENT_ID, user, { passengerId: PASSENGER_ID })).rejects.toThrow(ForbiddenException);
    });

    it('deve lançar ForbiddenException quando o passageiro é de outro circuito, mesmo para o circuito', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR', congregationId: null });

      prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
      prismaMock.passenger.findUnique.mockResolvedValue(buildPassenger({ congregation: { circuitId: 'circuit-2' } }));

      await expect(service.create(EVENT_ID, user, { passengerId: PASSENGER_ID })).rejects.toThrow(ForbiddenException);
      expect(prismaMock.eventPassenger.create).not.toHaveBeenCalled();
    });

    it('deve permitir ao circuito inscrever passageiro já cadastrado de qualquer congregação do circuito', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR', congregationId: null });
      const passenger = buildPassenger({ congregationId: 'other-congregation' });

      prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);
      mockEnrollment(buildEventPassenger());

      await service.create(EVENT_ID, user, { passengerId: PASSENGER_ID });

      expect(prismaMock.eventPassenger.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ congregationId: 'other-congregation' }) }),
      );
    });

    it('deve lançar UnprocessableEntityException quando dia cancelado para congresso', async () => {
      const user = buildUser();
      const event = buildEvent({
        type: 'REGIONAL_CONVENTION',
        eventDays: [
          buildEventDay({ id: DAY_ID_1, status: 'CANCELLED' }),
          buildEventDay({ id: DAY_ID_2, dayNumber: 2, status: 'ACTIVE' }),
        ],
      });
      const passenger = buildPassenger();

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);

      await expect(service.create(EVENT_ID, user, { passengerId: PASSENGER_ID, dayIds: [DAY_ID_1] })).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve lançar UnprocessableEntityException quando dayIds ausente para congresso regional com vários dias', async () => {
      const user = buildUser();
      const event = buildEvent({
        type: 'REGIONAL_CONVENTION',
        eventDays: [buildEventDay({ id: DAY_ID_1 }), buildEventDay({ id: DAY_ID_2, dayNumber: 2 })],
      });
      const passenger = buildPassenger();

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);

      await expect(service.create(EVENT_ID, user, { passengerId: PASSENGER_ID })).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it.each(['OTHER', 'REGIONAL_CONVENTION'])(
      'deve auto-selecionar o único dia ACTIVE para o tipo %s sem dayIds',
      async (type) => {
        const event = buildEvent({ type });

        prismaMock.event.findUnique.mockResolvedValue(event as never);
        prismaMock.passenger.findUnique.mockResolvedValue(buildPassenger());
        prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
        prismaMock.eventPassenger.findFirst.mockResolvedValue(null);
        mockEnrollment(buildEventPassenger());

        await service.create(EVENT_ID, buildUser(), { passengerId: PASSENGER_ID });

        expect(prismaMock.eventPassenger.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              eventPassengerDays: { create: [{ eventDayId: DAY_ID_1 }] },
            }),
          }),
        );
      },
    );

    it('deve dizer que não há dias ativos, e não pedir dayIds, quando o único dia do tipo Outro está cancelado', async () => {
      const event = buildEvent({ type: 'OTHER', eventDays: [buildEventDay({ status: 'CANCELLED' })] });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(buildPassenger());
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);

      await expect(service.create(EVENT_ID, buildUser(), { passengerId: PASSENGER_ID })).rejects.toThrow(
        'O evento não possui dias ativos',
      );
    });

    it('deve lançar UnprocessableEntityException quando dayIds ausente para o tipo Outro com vários dias', async () => {
      const event = buildEvent({
        type: 'OTHER',
        eventDays: [buildEventDay({ id: DAY_ID_1 }), buildEventDay({ id: DAY_ID_2 })],
      });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(buildPassenger());
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);

      await expect(service.create(EVENT_ID, buildUser(), { passengerId: PASSENGER_ID })).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve lançar UnprocessableEntityException quando nem passengerId nem name+rg enviados', async () => {
      const event = buildEvent();
      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(service.create(EVENT_ID, buildUser(), {})).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve lançar UnprocessableEntityException quando ambos passengerId e name+rg enviados', async () => {
      const event = buildEvent();
      prismaMock.event.findUnique.mockResolvedValue(event as never);

      await expect(
        service.create(EVENT_ID, buildUser(), { passengerId: PASSENGER_ID, name: 'João', rg: '12345678X' }),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve lançar UnprocessableEntityException quando lista da congregação está finalizada (passageiro existente)', async () => {
      const user = buildUser({ role: 'CONGREGATION_COORDINATOR' });
      const event = buildEvent();
      const passenger = buildPassenger();

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);
      congregationEventStatusMock.ensureNotFinalized.mockRejectedValue(
        new UnprocessableEntityException(
          'A lista desta congregação já foi finalizada. Não é possível alterar inscrições',
        ),
      );

      await expect(service.create(EVENT_ID, user, { passengerId: PASSENGER_ID })).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve bloquear inscrição inline sem criar Passenger quando lista está finalizada', async () => {
      const user = buildUser({ role: 'CONGREGATION_COORDINATOR' });
      const event = buildEvent();

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      congregationEventStatusMock.ensureNotFinalized.mockRejectedValue(
        new UnprocessableEntityException(
          'A lista desta congregação já foi finalizada. Não é possível alterar inscrições',
        ),
      );

      await expect(service.create(EVENT_ID, user, { name: 'João Silva', rg: '12.345.678-X' })).rejects.toThrow(
        UnprocessableEntityException,
      );

      expect(passengersServiceMock.create).not.toHaveBeenCalled();
    });

    // ── create with initial payment ──────────────────────────────

    it('deve criar inscrição com pagamento total e status PAID', async () => {
      const user = buildUser();
      const event = buildEvent({ ticketPrice: 25.0 });
      const passenger = buildPassenger();
      const ep = buildEventPassenger({ totalAmount: 25.0, paidAmount: 25.0, paymentStatus: 'PAID' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);
      mockEnrollment(ep);
      prismaMock.payment.create.mockResolvedValue({
        id: PAYMENT_ID,
        amount: 25.0,
        paidAt: new Date('2026-05-01T10:00:00Z'),
        observations: null,
        eventPassengerId: EP_ID,
        registeredById: USER_ID,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as never);
      prismaMock.auditLog.create.mockResolvedValue({} as never);

      const result = await service.create(EVENT_ID, user, {
        passengerId: PASSENGER_ID,
        payment: { amount: 25.0, paidAt: '2026-05-01T10:00:00Z' },
      });

      expect(result.id).toBe(EP_ID);
      expect(result.paymentStatus).toBe('PAID');
      expect(prismaMock.$transaction).toHaveBeenCalled();
    });

    it('deve criar inscrição com pagamento parcial e status PARTIAL', async () => {
      const user = buildUser();
      const event = buildEvent({ ticketPrice: 25.0 });
      const passenger = buildPassenger();
      const ep = buildEventPassenger({ totalAmount: 25.0, paidAmount: 10.0, paymentStatus: 'PARTIAL' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);
      mockEnrollment(ep);
      prismaMock.payment.create.mockResolvedValue({
        id: PAYMENT_ID,
        amount: 10.0,
        paidAt: new Date('2026-05-01T10:00:00Z'),
        observations: null,
        eventPassengerId: EP_ID,
        registeredById: USER_ID,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as never);
      prismaMock.auditLog.create.mockResolvedValue({} as never);

      const result = await service.create(EVENT_ID, user, {
        passengerId: PASSENGER_ID,
        payment: { amount: 10.0, paidAt: '2026-05-01T10:00:00Z' },
      });

      expect(result.id).toBe(EP_ID);
      expect(result.paymentStatus).toBe('PARTIAL');
      expect(prismaMock.$transaction).toHaveBeenCalled();
    });

    it('deve lançar UnprocessableEntityException quando pagamento e isenção enviados juntos', async () => {
      await expect(
        service.create(EVENT_ID, buildUser(), {
          passengerId: PASSENGER_ID,
          exemptionReason: 'Pioneiro regular',
          payment: { amount: 25.0, paidAt: '2026-05-01T10:00:00Z' },
        }),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve lançar UnprocessableEntityException quando valor excede totalAmount', async () => {
      const user = buildUser();
      const event = buildEvent({ ticketPrice: 25.0 });
      const passenger = buildPassenger();

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);

      await expect(
        service.create(EVENT_ID, user, {
          passengerId: PASSENGER_ID,
          payment: { amount: 50.0, paidAt: '2026-05-01T10:00:00Z' },
        }),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve lançar UnprocessableEntityException quando paidAt é data futura', async () => {
      const user = buildUser();
      const event = buildEvent({ ticketPrice: 25.0 });
      const passenger = buildPassenger();

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);

      await expect(
        service.create(EVENT_ID, user, {
          passengerId: PASSENGER_ID,
          payment: { amount: 25.0, paidAt: '2099-12-31T23:59:59Z' },
        }),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve lançar UnprocessableEntityException quando prazo de pagamento expirou para role de congregação', async () => {
      const user = buildUser({ role: 'CONGREGATION_COORDINATOR' });
      const event = buildEvent({ ticketPrice: 25.0, paymentDeadline: PAST_DEADLINE });
      const passenger = buildPassenger();

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);

      await expect(
        service.create(EVENT_ID, user, {
          passengerId: PASSENGER_ID,
          payment: { amount: 25.0, paidAt: '2026-05-01T10:00:00Z' },
        }),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve permitir pagamento após prazo para role de circuito', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      const event = buildEvent({ ticketPrice: 25.0, paymentDeadline: PAST_DEADLINE });
      const passenger = buildPassenger();
      const ep = buildEventPassenger({ totalAmount: 25.0, paidAmount: 25.0, paymentStatus: 'PAID' });

      prismaMock.event.findUnique.mockResolvedValue(event as never);
      prismaMock.passenger.findUnique.mockResolvedValue(passenger);
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);
      prismaMock.eventPassenger.findFirst.mockResolvedValue(null);
      mockEnrollment(ep);
      prismaMock.payment.create.mockResolvedValue({
        id: PAYMENT_ID,
        amount: 25.0,
        paidAt: new Date('2026-05-01T10:00:00Z'),
        observations: null,
        eventPassengerId: EP_ID,
        registeredById: USER_ID,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as never);
      prismaMock.auditLog.create.mockResolvedValue({} as never);

      const result = await service.create(EVENT_ID, user, {
        passengerId: PASSENGER_ID,
        payment: { amount: 25.0, paidAt: '2026-05-01T10:00:00Z' },
      });

      expect(result.id).toBe(EP_ID);
      expect(prismaMock.$transaction).toHaveBeenCalled();
    });
  });

  // ── findByEvent ────────────────────────────────────────────────
  describe('findByEvent', () => {
    function setupFindByEventMocks(
      overrides: {
        passengers?: PrismaEventPassenger[];
        count?: number;
        breakdown?: Array<{ paymentStatus: string; _count: number; _sum: { totalAmount: number; paidAmount: number } }>;
        /** Dias do evento encontrados pela validação do filtro `eventDayIds`. */
        filterDayIds?: string[];
        /** Dias ativos, com a contagem de inscritos, lidos para a facet `byDay`. */
        activeDays?: Array<{ id: string; dayNumber: number; label: string; going: number }>;
      } = {},
    ): void {
      prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
      prismaMock.eventPassenger.findMany.mockResolvedValue((overrides.passengers ?? [buildEventPassenger()]) as never);
      prismaMock.eventPassenger.count.mockResolvedValue(overrides.count ?? 1);
      // A facet `byDay` usa a transação em lote, que recebe a lista de consultas.
      (prismaMock.$transaction as unknown as jest.Mock).mockImplementation((queries: Array<Promise<unknown>>) =>
        Promise.all(queries),
      );
      const filterDays = (overrides.filterDayIds ?? []).map((id) => ({ id }));
      const activeDays = (overrides.activeDays ?? []).map(({ going, ...day }) => ({
        ...day,
        _count: { eventPassengerDays: going },
      }));
      // A validação do filtro busca por `id`; a facet, por `status`.
      (prismaMock.eventDay.findMany as unknown as jest.Mock).mockImplementation(
        ({ where }: { where: { id?: unknown } }) => Promise.resolve(where.id ? filterDays : activeDays),
      );
      (prismaMock.eventPassenger.groupBy as unknown as jest.Mock).mockResolvedValue(
        overrides.breakdown ?? [
          { paymentStatus: 'PAID', _count: 3, _sum: { totalAmount: 75, paidAmount: 75 } },
          { paymentStatus: 'PARTIAL', _count: 2, _sum: { totalAmount: 50, paidAmount: 20 } },
          { paymentStatus: 'PENDING', _count: 4, _sum: { totalAmount: 100, paidAmount: 0 } },
          { paymentStatus: 'EXEMPT', _count: 1, _sum: { totalAmount: 25, paidAmount: 0 } },
        ],
      );
    }

    const OTHER_CONGREGATION_ID = 'c9c9c9c9-0000-0000-0000-000000000009';
    const CIRCUIT_ID = 'circuit-1';

    it('deve retornar lista paginada de inscrições com financialSummary (EXEMPT excluído dos monetários)', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      setupFindByEventMocks();

      const result = await service.findByEvent(EVENT_ID, user, {});

      expect(result.data).toHaveLength(1);
      expect(result.data[0]!.passenger.rg).toBe(DECRYPTED_RG);
      expect(result.meta).toEqual({ total: 1, page: 1, limit: 20, totalPages: 1 });
      expect(result.financialSummary).toBeDefined();
      expect(result.financialSummary.totalPassengers).toBe(10); // inclui EXEMPT
      // EXEMPT(25) excluído: expected=225, received=95, pending=130
      expect(result.financialSummary.totalExpected).toBe('225.00');
      expect(result.financialSummary.totalReceived).toBe('95.00');
      expect(result.financialSummary.totalPending).toBe('130.00');
      expect(result.financialSummary.byStatus).toEqual({ paid: 3, partial: 2, pending: 4, exempt: 1 });
    });

    it('deve incluir congregationName para role de circuito', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      setupFindByEventMocks();

      const result = await service.findByEvent(EVENT_ID, user, {});

      expect(result.data[0]!.congregationName).toBe('Congregação Cidade Popular');
    });

    it('não deve incluir congregationName para role de congregação', async () => {
      const user = buildUser({ role: 'CONGREGATION_COORDINATOR', congregationId: CONGREGATION_ID });
      setupFindByEventMocks();

      const result = await service.findByEvent(EVENT_ID, user, {});

      expect(result.data[0]!.congregationName).toBeUndefined();
    });

    it('deve filtrar por congregação para role de congregação', async () => {
      const user = buildUser({ role: 'CONGREGATION_COORDINATOR', congregationId: CONGREGATION_ID });
      setupFindByEventMocks({ passengers: [], count: 0 });

      await service.findByEvent(EVENT_ID, user, {});

      expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { eventId: EVENT_ID, congregationId: CONGREGATION_ID },
        }),
      );
    });

    it('deve listar todas congregações para role de circuito', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      setupFindByEventMocks({ passengers: [], count: 0 });

      await service.findByEvent(EVENT_ID, user, {});

      expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { eventId: EVENT_ID },
        }),
      );
    });

    it('deve permitir role de circuito filtrar por congregação do circuito', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      setupFindByEventMocks({ passengers: [], count: 0 });
      prismaMock.congregation.findUnique.mockResolvedValue({ circuitId: CIRCUIT_ID } as never);

      await service.findByEvent(EVENT_ID, user, { congregationId: CONGREGATION_ID });

      expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { eventId: EVENT_ID, congregationId: CONGREGATION_ID },
        }),
      );
    });

    it('deve lançar NotFoundException quando congregação filtrada não pertence ao circuito', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      setupFindByEventMocks({ passengers: [], count: 0 });
      prismaMock.congregation.findUnique.mockResolvedValue({ circuitId: 'circuit-outro' } as never);

      await expect(service.findByEvent(EVENT_ID, user, { congregationId: OTHER_CONGREGATION_ID })).rejects.toThrow(
        NotFoundException,
      );
    });

    it('deve lançar ForbiddenException quando role de congregação pede outra congregação', async () => {
      const user = buildUser({ role: 'CONGREGATION_COORDINATOR', congregationId: CONGREGATION_ID });
      setupFindByEventMocks({ passengers: [], count: 0 });

      await expect(service.findByEvent(EVENT_ID, user, { congregationId: OTHER_CONGREGATION_ID })).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('deve filtrar por nome do passageiro (parcial, case-insensitive)', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      setupFindByEventMocks({ passengers: [], count: 0 });

      await service.findByEvent(EVENT_ID, user, { name: 'joão' });

      expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { eventId: EVENT_ID, passenger: { name: { contains: 'joão', mode: 'insensitive' } } },
        }),
      );
    });

    it('deve filtrar por dias de evento em combo (união)', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      setupFindByEventMocks({ passengers: [], count: 0, filterDayIds: [DAY_ID_1, DAY_ID_2] });

      await service.findByEvent(EVENT_ID, user, { eventDayIds: [DAY_ID_1, DAY_ID_2] });

      expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            eventId: EVENT_ID,
            eventPassengerDays: { some: { eventDayId: { in: [DAY_ID_1, DAY_ID_2] } } },
          },
        }),
      );
    });

    it('deve aceitar dia cancelado que pertence ao evento no filtro', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      setupFindByEventMocks({ passengers: [], count: 0, filterDayIds: [DAY_ID_1] });

      await expect(service.findByEvent(EVENT_ID, user, { eventDayIds: [DAY_ID_1] })).resolves.toBeDefined();
    });

    it('deve lançar UnprocessableEntityException quando um dia não pertence ao evento', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      setupFindByEventMocks({ passengers: [], count: 0, filterDayIds: [DAY_ID_1] });

      await expect(service.findByEvent(EVENT_ID, user, { eventDayIds: [DAY_ID_1, DAY_ID_3] })).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve combinar filtros (name + paymentStatus + dias) com AND', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      setupFindByEventMocks({ passengers: [], count: 0, filterDayIds: [DAY_ID_1] });

      await service.findByEvent(EVENT_ID, user, { name: 'ana', paymentStatus: 'PENDING', eventDayIds: [DAY_ID_1] });

      expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            eventId: EVENT_ID,
            paymentStatus: 'PENDING',
            passenger: { name: { contains: 'ana', mode: 'insensitive' } },
            eventPassengerDays: { some: { eventDayId: { in: [DAY_ID_1] } } },
          },
        }),
      );
    });

    it('deve calcular financialSummary sobre o escopo, sem os filtros de busca', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      setupFindByEventMocks();

      await service.findByEvent(EVENT_ID, user, { paymentStatus: 'PENDING', name: 'ana' });

      // groupBy (financialSummary) usa baseWhere (escopo), não filteredWhere
      expect(prismaMock.eventPassenger.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { eventId: EVENT_ID },
        }),
      );
    });

    it('deve lançar ForbiddenException quando role de congregação sem congregationId', async () => {
      const user = buildUser({ role: 'CONGREGATION_COORDINATOR', congregationId: null });
      prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);

      await expect(service.findByEvent(EVENT_ID, user, {})).rejects.toThrow(ForbiddenException);
    });

    it('deve lançar NotFoundException quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await expect(service.findByEvent(EVENT_ID, buildUser(), {})).rejects.toThrow(NotFoundException);
    });

    describe('busca por q', () => {
      const circuitUser = buildUser({ role: 'CIRCUIT_COORDINATOR' });

      it.each(['12.345.678-x', '12345678X', '12345678x'])(
        'deve buscar o RG %s pelo mesmo hash, com ou sem pontuação',
        async (q) => {
          setupFindByEventMocks();

          await service.findByEvent(EVENT_ID, circuitUser, { q });

          expect(encryptionMock.hash).toHaveBeenCalledWith('12345678X');
          expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { eventId: EVENT_ID, passenger: { rgHash: RG_HASH } } }),
          );
        },
      );

      it('deve buscar 123-4 só pelo hash do RG normalizado', async () => {
        setupFindByEventMocks();

        await service.findByEvent(EVENT_ID, circuitUser, { q: '123-4' });

        expect(encryptionMock.hash).toHaveBeenCalledWith('1234');
        expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { eventId: EVENT_ID, passenger: { rgHash: RG_HASH } } }),
        );
      });

      it('deve buscar 1234 pelo mesmo hash de 123-4, sem deixar de buscar pelo nome', async () => {
        setupFindByEventMocks();

        await service.findByEvent(EVENT_ID, circuitUser, { q: '1234' });

        expect(encryptionMock.hash).toHaveBeenCalledWith('1234');
        expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              eventId: EVENT_ID,
              passenger: { OR: [{ rgHash: RG_HASH }, { name: { contains: '1234', mode: 'insensitive' } }] },
            },
          }),
        );
      });

      it('deve buscar por name quando q vem só com espaços', async () => {
        setupFindByEventMocks();
        const query = plainToInstance(EventPassengerQueryDto, { q: '   ', name: 'Maria' });

        await service.findByEvent(EVENT_ID, circuitUser, query);

        expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { eventId: EVENT_ID, passenger: { name: { contains: 'Maria', mode: 'insensitive' } } },
          }),
        );
      });

      it('deve buscar por nome parcial quando q não tem formato de RG', async () => {
        setupFindByEventMocks();

        await service.findByEvent(EVENT_ID, circuitUser, { q: 'joão' });

        expect(encryptionMock.hash).not.toHaveBeenCalled();
        expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { eventId: EVENT_ID, passenger: { name: { contains: 'joão', mode: 'insensitive' } } },
          }),
        );
      });

      it('deve dar preferência a q quando q e name vêm juntos', async () => {
        setupFindByEventMocks();

        await service.findByEvent(EVENT_ID, circuitUser, { q: 'ana', name: 'joão' });

        expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { eventId: EVENT_ID, passenger: { name: { contains: 'ana', mode: 'insensitive' } } },
          }),
        );
      });

      it('deve manter name como busca só por nome, mesmo com formato de RG', async () => {
        setupFindByEventMocks();

        await service.findByEvent(EVENT_ID, circuitUser, { name: '123456789' });

        expect(encryptionMock.hash).not.toHaveBeenCalled();
        expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { eventId: EVENT_ID, passenger: { name: { contains: '123456789', mode: 'insensitive' } } },
          }),
        );
      });

      it('não deve registrar o termo buscado nem o hash no log', async () => {
        setupFindByEventMocks();
        const debugSpy = jest.spyOn(Logger.prototype, 'debug').mockImplementation();

        await service.findByEvent(EVENT_ID, circuitUser, { q: '12.345.678-x' });
        const logged = JSON.stringify(debugSpy.mock.calls);
        debugSpy.mockRestore();

        expect(logged).toContain(EVENT_ID);
        expect(logged).not.toContain('12.345.678-x');
        expect(logged).not.toContain('12345678X');
        expect(logged).not.toContain(RG_HASH);
      });
    });

    describe('daysMatch', () => {
      const circuitUser = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      const eventDayIds = [DAY_ID_1, DAY_ID_2];

      it('deve unir os dias com daysMatch=any', async () => {
        setupFindByEventMocks({ filterDayIds: eventDayIds });

        await service.findByEvent(EVENT_ID, circuitUser, { eventDayIds, daysMatch: 'any' });

        expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { eventId: EVENT_ID, eventPassengerDays: { some: { eventDayId: { in: eventDayIds } } } },
          }),
        );
      });

      it('deve exigir todos os dias com daysMatch=all', async () => {
        setupFindByEventMocks({ filterDayIds: eventDayIds });

        await service.findByEvent(EVENT_ID, circuitUser, { eventDayIds, daysMatch: 'all' });

        expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              eventId: EVENT_ID,
              AND: [
                { eventPassengerDays: { some: { eventDayId: DAY_ID_1 } } },
                { eventPassengerDays: { some: { eventDayId: DAY_ID_2 } } },
              ],
            },
          }),
        );
      });

      it('deve ignorar daysMatch=all quando nenhum dia é informado', async () => {
        setupFindByEventMocks();

        await service.findByEvent(EVENT_ID, circuitUser, { daysMatch: 'all' });

        expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { eventId: EVENT_ID } }),
        );
      });
    });

    describe('sort', () => {
      const circuitUser = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      const byName = [{ passenger: { name: 'asc' } }, { id: 'asc' }];

      it.each([
        { sort: undefined, orderBy: byName },
        { sort: 'name' as const, orderBy: byName },
        { sort: 'congregation' as const, orderBy: [{ congregation: { name: 'asc' } }, ...byName] },
        { sort: 'recent' as const, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] },
      ])('deve ordenar por $sort com desempate por id', async ({ sort, orderBy }) => {
        setupFindByEventMocks();

        await service.findByEvent(EVENT_ID, circuitUser, { sort, page: 3, limit: 10 });

        expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ orderBy, skip: 20, take: 10 }),
        );
        expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
      });

      it('deve paginar openAmount no banco, com desempate por nome e id, e devolver na ordem dos IDs', async () => {
        setupFindByEventMocks({ passengers: ['a', 'b', 'c'].map((id) => buildEventPassenger({ id })) });
        prismaMock.$queryRaw.mockResolvedValue([{ id: 'c' }, { id: 'a' }]);

        const result = await service.findByEvent(EVENT_ID, circuitUser, { sort: 'openAmount', page: 3, limit: 2 });

        const [sql, ...params] = prismaMock.$queryRaw.mock.calls[0]!;
        const text = (sql as unknown as string[]).join('?').replace(/\s+/g, ' ');
        expect(text).toContain(
          "ORDER BY CASE WHEN ep.payment_status = 'EXEMPT' THEN 0 ELSE GREATEST(0, ep.total_amount - ep.paid_amount) END DESC, lower(p.name) ASC, ep.id ASC LIMIT ? OFFSET ?",
        );
        expect(params).toEqual([['a', 'b', 'c'], 2, 4]);
        expect(result.data.map(({ id }) => id)).toEqual(['c', 'a']);
      });

      it('deve aplicar escopo e filtros antes de ordenar por openAmount', async () => {
        setupFindByEventMocks();
        prismaMock.$queryRaw.mockResolvedValue([{ id: EP_ID }]);

        await service.findByEvent(EVENT_ID, buildUser(), { sort: 'openAmount', paymentStatus: 'PARTIAL' });

        expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith({
          where: { eventId: EVENT_ID, congregationId: CONGREGATION_ID, paymentStatus: 'PARTIAL' },
          select: { id: true },
        });
      });

      it('não deve consultar a ordenação por openAmount quando nada casa com os filtros', async () => {
        setupFindByEventMocks({ passengers: [], count: 0 });

        const result = await service.findByEvent(EVENT_ID, circuitUser, { sort: 'openAmount' });

        expect(result.data).toEqual([]);
        expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
      });
    });

    describe('withoutSeat e facets', () => {
      const circuitUser = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      const noSeatOnActiveDay = {
        eventPassengerDays: { some: { busId: null, eventDay: { status: 'ACTIVE' } } },
      };

      it('deve filtrar quem está sem poltrona só em dia ativo, sem perder o filtro de dias', async () => {
        setupFindByEventMocks({ filterDayIds: [DAY_ID_1] });

        await service.findByEvent(EVENT_ID, circuitUser, { withoutSeat: true, eventDayIds: [DAY_ID_1] });

        const daysWhere = { eventId: EVENT_ID, eventPassengerDays: { some: { eventDayId: { in: [DAY_ID_1] } } } };
        expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { AND: [daysWhere, noSeatOnActiveDay] } }),
        );
      });

      it('não deve filtrar com withoutSeat=false', async () => {
        setupFindByEventMocks();

        await service.findByEvent(EVENT_ID, circuitUser, { withoutSeat: false });

        expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { eventId: EVENT_ID } }),
        );
      });

      it('deve totalizar por status, sem valor em aberto para isento nem para pago a mais', async () => {
        setupFindByEventMocks({
          breakdown: [
            { paymentStatus: 'PARTIAL', _count: 2, _sum: { totalAmount: 50, paidAmount: 20 } },
            { paymentStatus: 'PAID', _count: 1, _sum: { totalAmount: 25, paidAmount: 50 } },
            { paymentStatus: 'EXEMPT', _count: 1, _sum: { totalAmount: 25, paidAmount: 0 } },
          ],
        });

        const { facets } = await service.findByEvent(EVENT_ID, circuitUser, {});

        expect(facets.byStatus).toEqual({
          PENDING: { count: 0, totalAmount: '0.00', paidAmount: '0.00', openAmount: '0.00' },
          PARTIAL: { count: 2, totalAmount: '50.00', paidAmount: '20.00', openAmount: '30.00' },
          PAID: { count: 1, totalAmount: '25.00', paidAmount: '50.00', openAmount: '0.00' },
          EXEMPT: { count: 1, totalAmount: '25.00', paidAmount: '0.00', openAmount: '0.00' },
        });
      });

      it('deve contar quem vai e quem não vai em cada dia ativo', async () => {
        setupFindByEventMocks({
          count: 10,
          activeDays: [
            { id: DAY_ID_1, dayNumber: 1, label: 'Sexta', going: 7 },
            { id: DAY_ID_2, dayNumber: 2, label: 'Sábado', going: 10 },
          ],
        });

        const { facets } = await service.findByEvent(EVENT_ID, circuitUser, {});

        expect(facets.byDay).toEqual([
          { eventDayId: DAY_ID_1, dayNumber: 1, label: 'Sexta', going: 7, notGoing: 3 },
          { eventDayId: DAY_ID_2, dayNumber: 2, label: 'Sábado', going: 10, notGoing: 0 },
        ]);
      });

      it('deve fechar going e notGoing com o total lido no mesmo snapshot dos dias', async () => {
        // Fora da transação, a contagem ainda não vê a inscrição que os dias já contam.
        setupFindByEventMocks({ count: 9 });
        const snapshotDay = { id: DAY_ID_1, dayNumber: 1, label: 'Sexta', _count: { eventPassengerDays: 10 } };
        prismaMock.$transaction.mockResolvedValue([10, [snapshotDay]]);

        const { facets } = await service.findByEvent(EVENT_ID, circuitUser, {});

        expect(prismaMock.$transaction).toHaveBeenCalledWith([expect.anything(), expect.anything()], {
          isolationLevel: 'RepeatableRead',
        });
        expect(facets.byDay).toEqual([{ eventDayId: DAY_ID_1, dayNumber: 1, label: 'Sexta', going: 10, notGoing: 0 }]);
      });

      it('deve aplicar a cada facet só os filtros dela, dentro do escopo da congregação', async () => {
        setupFindByEventMocks({ filterDayIds: [DAY_ID_1] });

        await service.findByEvent(EVENT_ID, buildUser({ role: 'CONGREGATION_ASSISTANT' }), {
          q: 'ana',
          paymentStatus: 'PENDING',
          eventDayIds: [DAY_ID_1],
          withoutSeat: true,
        });

        const scope = { eventId: EVENT_ID, congregationId: CONGREGATION_ID };
        const search = { ...scope, passenger: { name: { contains: 'ana', mode: 'insensitive' } } };
        const days = { ...search, eventPassengerDays: { some: { eventDayId: { in: [DAY_ID_1] } } } };
        const withoutSeat = { AND: [days, noSeatOnActiveDay] };
        const groupByWheres = (prismaMock.eventPassenger.groupBy as unknown as jest.Mock).mock.calls.map(
          ([args]: [{ where: unknown }]) => args.where,
        );
        const countWheres = prismaMock.eventPassenger.count.mock.calls.map(([args]) => args?.where);

        // Resumo financeiro: só o escopo. byStatus: tudo, menos paymentStatus.
        expect(groupByWheres).toEqual([scope, withoutSeat]);
        // Total da lista, facet withoutSeat e base do byDay.
        expect(countWheres).toHaveLength(3);
        expect(countWheres).toEqual(
          expect.arrayContaining([{ ...withoutSeat, paymentStatus: 'PENDING' }, withoutSeat, search]),
        );
        expect(prismaMock.eventDay.findMany).toHaveBeenCalledWith({
          where: { eventId: EVENT_ID, status: 'ACTIVE' },
          orderBy: { dayNumber: 'asc' },
          select: {
            id: true,
            dayNumber: true,
            label: true,
            _count: { select: { eventPassengerDays: { where: { eventPassenger: search } } } },
          },
        });
      });
    });
  });

  // ── findOne ────────────────────────────────────────────────────
  describe('findOne', () => {
    it('deve retornar inscrição com dias e passageiro', async () => {
      const ep = { ...buildEventPassenger(), event: { circuitId: 'circuit-1' } };
      prismaMock.eventPassenger.findUnique.mockResolvedValue(ep as never);

      const result = await service.findOne(EP_ID, buildUser());

      expect(result.id).toBe(EP_ID);
      expect(result.passenger.name).toBe('João Silva');
      expect(result.passenger.rg).toBe(DECRYPTED_RG);
      expect(result.days).toHaveLength(1);
      expect(result.days[0]!.eventDayId).toBe(DAY_ID_1);
    });

    it('deve lançar NotFoundException quando inscrição não existe', async () => {
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);

      await expect(service.findOne('non-existent', buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar ForbiddenException quando circuitId do usuário não coincide', async () => {
      const ep = { ...buildEventPassenger(), event: { circuitId: 'outro-circuito' } };
      prismaMock.eventPassenger.findUnique.mockResolvedValue(ep as never);

      await expect(service.findOne(EP_ID, buildUser())).rejects.toThrow(ForbiddenException);
    });
  });

  // ── updateDays ────────────────────────────────────────────────
  describe('updateDays', () => {
    function buildEpWithEvent(overrides: { paidAmount?: number; paymentStatus?: string; event?: PrismaEvent } = {}): {
      id: string;
      totalAmount: number;
      paidAmount: number;
      paymentStatus: string;
      exemptionReason: null;
      observations: null;
      eventId: string;
      passengerId: string;
      congregationId: string;
      registeredById: string;
      createdAt: Date;
      updatedAt: Date;
      passenger: PrismaPassenger;
      event: PrismaEvent;
    } {
      return {
        id: EP_ID,
        totalAmount: 25.0,
        paidAmount: overrides.paidAmount ?? 0,
        paymentStatus: overrides.paymentStatus ?? 'PENDING',
        exemptionReason: null,
        observations: null,
        eventId: EVENT_ID,
        passengerId: PASSENGER_ID,
        congregationId: CONGREGATION_ID,
        registeredById: USER_ID,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-01T00:00:00Z'),
        passenger: buildPassenger(),
        event:
          overrides.event ??
          buildEvent({
            type: 'REGIONAL_CONVENTION',
            ticketPrice: 30.0,
            eventDays: [
              buildEventDay({ id: DAY_ID_1 }),
              buildEventDay({ id: DAY_ID_2, dayNumber: 2 }),
              buildEventDay({ id: DAY_ID_3, dayNumber: 3 }),
            ],
          }),
      };
    }

    /** Primeira leitura (autorização), releitura com a inscrição travada e resultado final. */
    function mockUpdate(locked: Partial<PrismaEventPassenger>, first = buildEpWithEvent()): void {
      prismaMock.eventPassenger.findUnique
        .mockResolvedValueOnce(first as never)
        .mockResolvedValueOnce(buildEventPassenger(locked) as never);
      prismaMock.event.findUnique.mockResolvedValue(first.event as never);
      prismaMock.eventPassenger.findUniqueOrThrow.mockResolvedValue(buildEventPassenger() as never);
    }

    it('deve mexer só na diferença dos dias e recalcular totalAmount', async () => {
      const [day] = buildEventPassenger().eventPassengerDays as [PrismaEventPassengerDay];
      mockUpdate({ eventPassengerDays: [day, { ...day, id: 'epd-2', eventDayId: DAY_ID_2 }] });

      const result = await service.updateDays(EP_ID, { dayIds: [DAY_ID_1, DAY_ID_3] }, buildUser());

      expect(result.id).toBe(EP_ID);
      expect(prismaMock.eventPassengerDay.deleteMany).toHaveBeenCalledWith({
        where: { eventPassengerId: EP_ID, eventDayId: { in: [DAY_ID_2] } },
      });
      expect(prismaMock.eventPassengerDay.createMany).toHaveBeenCalledWith({
        data: [{ eventPassengerId: EP_ID, eventDayId: DAY_ID_3 }],
      });
      expect(prismaMock.eventPassenger.update).toHaveBeenCalledWith({
        where: { id: EP_ID },
        data: { totalAmount: '60.00', paymentStatus: 'PENDING' },
      });
      expect(seatAllocationMock.fillFreeSeats).toHaveBeenCalledWith(
        prismaMock,
        [DAY_ID_2, DAY_ID_3],
        'REGISTRATION',
        USER_ID,
      );
    });

    it('deve recalcular paymentStatus com o valor pago lido depois da trava', async () => {
      mockUpdate({ paidAmount: 30 }, buildEpWithEvent({ paidAmount: 0 }));

      await service.updateDays(EP_ID, { dayIds: [DAY_ID_1, DAY_ID_2] }, buildUser());

      expect(prismaMock.eventPassenger.update).toHaveBeenCalledWith({
        where: { id: EP_ID },
        data: { totalAmount: '60.00', paymentStatus: 'PARTIAL' },
      });
    });

    it('deve manter EXEMPT inalterado ao atualizar dias', async () => {
      mockUpdate({ paymentStatus: 'EXEMPT' });

      await service.updateDays(EP_ID, { dayIds: [DAY_ID_1] }, buildUser());

      expect(prismaMock.eventPassenger.update).toHaveBeenCalledWith({
        where: { id: EP_ID },
        data: { totalAmount: '30.00', paymentStatus: 'EXEMPT' },
      });
    });

    it('deve lançar NotFoundException quando a inscrição foi removida antes da trava', async () => {
      const first = buildEpWithEvent();
      prismaMock.eventPassenger.findUnique.mockResolvedValueOnce(first as never).mockResolvedValueOnce(null);
      prismaMock.event.findUnique.mockResolvedValue(first.event as never);

      await expect(service.updateDays(EP_ID, { dayIds: [DAY_ID_1] }, buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar NotFoundException quando inscrição não existe', async () => {
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);

      await expect(service.updateDays('non-existent', { dayIds: [DAY_ID_1] }, buildUser())).rejects.toThrow(
        NotFoundException,
      );
    });

    it('deve lançar UnprocessableEntityException quando evento não está OPEN', async () => {
      const epWithEvent = buildEpWithEvent({ event: buildEvent({ status: 'CLOSED' }) });

      prismaMock.eventPassenger.findUnique.mockResolvedValue(epWithEvent as never);

      await expect(service.updateDays(EP_ID, { dayIds: [DAY_ID_1] }, buildUser())).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve lançar UnprocessableEntityException quando dia inválido', async () => {
      const user = buildUser();
      const epWithEvent = buildEpWithEvent();
      prismaMock.eventPassenger.findUnique.mockResolvedValue(epWithEvent as never);
      prismaMock.event.findUnique.mockResolvedValue(epWithEvent.event as never);

      await expect(service.updateDays(EP_ID, { dayIds: ['non-existent-day'] }, user)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve lançar ForbiddenException quando congregação diferente', async () => {
      const user = buildUser({ congregationId: 'other-congregation' });
      prismaMock.eventPassenger.findUnique.mockResolvedValue(buildEpWithEvent() as never);

      await expect(service.updateDays(EP_ID, { dayIds: [DAY_ID_1] }, user)).rejects.toThrow(ForbiddenException);
    });

    it('deve lançar UnprocessableEntityException quando lista da congregação está finalizada', async () => {
      const user = buildUser();
      prismaMock.eventPassenger.findUnique.mockResolvedValue(buildEpWithEvent() as never);
      congregationEventStatusMock.ensureNotFinalized.mockRejectedValue(
        new UnprocessableEntityException(
          'A lista desta congregação já foi finalizada. Não é possível alterar inscrições',
        ),
      );

      await expect(service.updateDays(EP_ID, { dayIds: [DAY_ID_1] }, user)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });
  });

  // ── remove ────────────────────────────────────────────────────
  describe('remove', () => {
    beforeEach(() => {
      prismaMock.event.findUnique.mockResolvedValue(buildEvent() as never);
    });

    function buildEpWithEventForRemove(overrides: Record<string, unknown> = {}): unknown {
      return {
        id: EP_ID,
        totalAmount: 25.0,
        paidAmount: 0,
        paymentStatus: 'PENDING',
        exemptionReason: null,
        observations: null,
        eventId: EVENT_ID,
        passengerId: PASSENGER_ID,
        congregationId: CONGREGATION_ID,
        registeredById: USER_ID,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-01T00:00:00Z'),
        passenger: buildPassenger(),
        eventPassengerDays: [{ eventDayId: DAY_ID_1 }],
        event: buildEvent({
          registrationDeadline: (overrides.registrationDeadline as Date) ?? FUTURE_DEADLINE,
          status: (overrides.status as string) ?? 'OPEN',
        }),
      };
    }

    it('deve remover inscrição (hard-delete) com sucesso', async () => {
      const user = buildUser();
      prismaMock.eventPassenger.findUnique.mockResolvedValue(buildEpWithEventForRemove() as never);

      await service.remove(EP_ID, user);

      expect(prismaMock.eventPassenger.delete).toHaveBeenCalledWith({ where: { id: EP_ID } });
      expect(seatAllocationMock.fillFreeSeats).toHaveBeenCalledWith(prismaMock, [DAY_ID_1], 'REGISTRATION', USER_ID);
    });

    it('não deve levar o cadastro do passageiro para a auditoria', async () => {
      prismaMock.eventPassenger.findUnique.mockResolvedValue(buildEpWithEventForRemove() as never);

      await service.remove(EP_ID, buildUser());

      expect(auditLogMock.log).toHaveBeenCalledWith('DELETE', 'EventPassenger', EP_ID, USER_ID, {
        oldValues: expect.objectContaining({ passengerId: PASSENGER_ID, passenger: undefined }),
        newValues: null,
      });
    });

    it('deve lançar NotFoundException quando inscrição não existe', async () => {
      prismaMock.eventPassenger.findUnique.mockResolvedValue(null);

      await expect(service.remove('non-existent', buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar UnprocessableEntityException quando evento não está OPEN', async () => {
      prismaMock.eventPassenger.findUnique.mockResolvedValue(buildEpWithEventForRemove({ status: 'CLOSED' }) as never);

      await expect(service.remove(EP_ID, buildUser())).rejects.toThrow(UnprocessableEntityException);
    });

    it('deve lançar UnprocessableEntityException quando prazo expirou para role de congregação', async () => {
      prismaMock.eventPassenger.findUnique.mockResolvedValue(
        buildEpWithEventForRemove({ registrationDeadline: PAST_DEADLINE }) as never,
      );

      await expect(service.remove(EP_ID, buildUser({ role: 'CONGREGATION_COORDINATOR' }))).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve permitir remoção após prazo para role de circuito', async () => {
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR' });
      prismaMock.eventPassenger.findUnique.mockResolvedValue(
        buildEpWithEventForRemove({ registrationDeadline: PAST_DEADLINE }) as never,
      );

      await service.remove(EP_ID, user);

      expect(prismaMock.eventPassenger.delete).toHaveBeenCalledWith({ where: { id: EP_ID } });
    });

    it('deve lançar UnprocessableEntityException quando lista da congregação está finalizada', async () => {
      const user = buildUser();
      prismaMock.eventPassenger.findUnique.mockResolvedValue(buildEpWithEventForRemove() as never);
      congregationEventStatusMock.ensureNotFinalized.mockRejectedValue(
        new UnprocessableEntityException(
          'A lista desta congregação já foi finalizada. Não é possível alterar inscrições',
        ),
      );

      await expect(service.remove(EP_ID, user)).rejects.toThrow(UnprocessableEntityException);
    });
  });

  // ── exportPdf ──────────────────────────────────────────────────
  describe('exportPdf', () => {
    const CIRCUIT_ID = 'circuit-1';
    const OTHER_CONGREGATION_ID = 'c9c9c9c9-0000-0000-0000-000000000009';

    interface PdfEnrollment {
      observations: string | null;
      passenger: { name: string; rgEncrypted: string; phone: string | null };
      congregation: { name: string; code: string; circuit: { name: string } };
      eventPassengerDays: Array<{ eventDayId: string }>;
    }

    function buildEventWithCircuit(overrides: Partial<PrismaEvent> = {}): PrismaEvent & { circuit: { name: string } } {
      return { ...buildEvent({ circuitId: CIRCUIT_ID, ...overrides }), circuit: { name: 'SP019' } };
    }

    function buildEnrollment(overrides: Partial<PdfEnrollment> = {}): PdfEnrollment {
      return {
        observations: overrides.observations ?? null,
        passenger: overrides.passenger ?? { name: 'Ana Maria', rgEncrypted: ENCRYPTED_RG, phone: '11999990000' },
        congregation: overrides.congregation ?? {
          name: 'Congregação Cidade Popular',
          code: '105478',
          circuit: { name: 'SP019' },
        },
        eventPassengerDays: overrides.eventPassengerDays ?? [{ eventDayId: DAY_ID_1 }],
      };
    }

    const BOARDING = { variant: 'boarding' as const };
    const CARRIER = { variant: 'carrier' as const };

    function setupHappyPath(enrollments: PdfEnrollment[] = [buildEnrollment()]): void {
      prismaMock.event.findUnique.mockResolvedValue(buildEventWithCircuit() as never);
      prismaMock.user.findUnique.mockResolvedValue({ name: 'João Coordenador' } as never);
      prismaMock.eventPassenger.count.mockResolvedValue(enrollments.length);
      prismaMock.eventPassenger.findMany.mockResolvedValue(enrollments as never);
    }

    const circuitUser = (): JwtPayload =>
      buildUser({ role: 'CIRCUIT_COORDINATOR', circuitId: CIRCUIT_ID, congregationId: null });

    it('deve lançar NotFoundException quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await expect(service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING)).rejects.toThrow(NotFoundException);
    });

    it('deve lançar NotFoundException quando o evento pertence a outro circuito (path)', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildEventWithCircuit({ circuitId: 'circuit-2' }) as never);
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR', circuitId: 'circuit-2', congregationId: null });

      await expect(service.exportPdf(CIRCUIT_ID, EVENT_ID, user, BOARDING)).rejects.toThrow(NotFoundException);
    });

    it('deve lançar ForbiddenException quando o circuito do JWT diverge do evento', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildEventWithCircuit() as never);
      const user = buildUser({ role: 'CIRCUIT_COORDINATOR', circuitId: 'circuit-outro', congregationId: null });

      await expect(service.exportPdf(CIRCUIT_ID, EVENT_ID, user, BOARDING)).rejects.toThrow(ForbiddenException);
    });

    it('deve lançar ForbiddenException quando role de congregação pede a variante carrier (RG)', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildEventWithCircuit() as never);
      const user = buildUser({ role: 'CONGREGATION_COORDINATOR', circuitId: CIRCUIT_ID });

      await expect(service.exportPdf(CIRCUIT_ID, EVENT_ID, user, CARRIER)).rejects.toThrow(ForbiddenException);
    });

    it('deve lançar ForbiddenException quando role de congregação não tem congregationId no JWT', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildEventWithCircuit() as never);
      const user = buildUser({ role: 'CONGREGATION_COORDINATOR', circuitId: CIRCUIT_ID, congregationId: null });

      await expect(service.exportPdf(CIRCUIT_ID, EVENT_ID, user, BOARDING)).rejects.toThrow(ForbiddenException);
    });

    it('deve lançar ForbiddenException quando role de congregação pede outra congregação', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildEventWithCircuit() as never);
      const user = buildUser({ role: 'CONGREGATION_COORDINATOR', circuitId: CIRCUIT_ID });

      await expect(
        service.exportPdf(CIRCUIT_ID, EVENT_ID, user, { congregationId: OTHER_CONGREGATION_ID, ...BOARDING }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('deve permitir role de congregação exportando a própria congregação', async () => {
      setupHappyPath();
      const user = buildUser({ role: 'CONGREGATION_COORDINATOR', circuitId: CIRCUIT_ID });

      const result = await service.exportPdf(CIRCUIT_ID, EVENT_ID, user, {
        congregationId: CONGREGATION_ID,
        ...BOARDING,
      });

      expect(result.buffer).toBeInstanceOf(Buffer);
      expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { eventId: EVENT_ID, congregationId: CONGREGATION_ID } }),
      );
    });

    it('deve buscar todos os inscritos para role de circuito sem filtro', async () => {
      setupHappyPath();

      await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING);

      expect(prismaMock.eventPassenger.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { eventId: EVENT_ID } }),
      );
    });

    it('deve lançar NotFoundException quando role de circuito filtra congregação de outro circuito', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildEventWithCircuit() as never);
      prismaMock.congregation.findUnique.mockResolvedValue({ circuitId: 'circuit-2' } as never);

      await expect(
        service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), { congregationId: OTHER_CONGREGATION_ID, ...BOARDING }),
      ).rejects.toThrow(NotFoundException);
    });

    it('deve lançar UnprocessableEntityException quando excede o teto de passageiros', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildEventWithCircuit() as never);
      prismaMock.eventPassenger.count.mockResolvedValue(2001);

      await expect(service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('não deve descriptografar RG na variante boarding (sem RG)', async () => {
      setupHappyPath();

      await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING);

      expect(encryptionMock.decrypt).not.toHaveBeenCalled();
    });

    it('deve descriptografar RG de cada passageiro na variante carrier', async () => {
      setupHappyPath([
        buildEnrollment(),
        buildEnrollment({ passenger: { name: 'Bruno', rgEncrypted: ENCRYPTED_RG, phone: null } }),
      ]);

      await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), CARRIER);

      expect(encryptionMock.decrypt).toHaveBeenCalledTimes(2);
    });

    it('deve usar a cidade e o estado do circuito quando o evento não os tem', async () => {
      setupHappyPath();
      prismaMock.event.findUnique.mockResolvedValue({
        ...buildEventWithCircuit(),
        city: null,
        state: null,
        circuit: { name: 'SP019', city: 'Campinas', state: 'SP' },
      } as never);

      await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING);

      expect(pdfServiceMock.generatePassengerList).toHaveBeenCalledWith(
        expect.objectContaining({ eventCity: 'Campinas', eventState: 'SP' }),
      );
    });

    it('deve chamar generatePassengerList com generatedByName e variant corretos', async () => {
      setupHappyPath();

      await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), CARRIER);

      expect(pdfServiceMock.generatePassengerList).toHaveBeenCalledWith(
        expect.objectContaining({
          generatedByName: 'João Coordenador',
          variant: 'carrier',
          circuitName: 'SP019',
        }),
      );
    });

    it('deve compor o eventTitle com o rótulo "Assembleia" para eventos do tipo ASSEMBLY', async () => {
      prismaMock.event.findUnique.mockResolvedValue(
        buildEventWithCircuit({ type: 'ASSEMBLY', title: 'Ouça o que o espírito tem a dizer' }) as never,
      );
      prismaMock.user.findUnique.mockResolvedValue({ name: 'João Coordenador' } as never);
      prismaMock.eventPassenger.count.mockResolvedValue(1);
      prismaMock.eventPassenger.findMany.mockResolvedValue([buildEnrollment()] as never);

      await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING);

      expect(pdfServiceMock.generatePassengerList).toHaveBeenCalledWith(
        expect.objectContaining({ eventTitle: 'Assembleia Ouça o que o espírito tem a dizer' }),
      );
    });

    it('deve compor o eventTitle com o rótulo "Congresso" para eventos do tipo REGIONAL_CONVENTION', async () => {
      prismaMock.event.findUnique.mockResolvedValue(
        buildEventWithCircuit({ type: 'REGIONAL_CONVENTION', title: 'Felicidade Eterna' }) as never,
      );
      prismaMock.user.findUnique.mockResolvedValue({ name: 'João Coordenador' } as never);
      prismaMock.eventPassenger.count.mockResolvedValue(1);
      prismaMock.eventPassenger.findMany.mockResolvedValue([buildEnrollment()] as never);

      await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING);

      expect(pdfServiceMock.generatePassengerList).toHaveBeenCalledWith(
        expect.objectContaining({ eventTitle: 'Congresso Felicidade Eterna' }),
      );
    });

    it('deve usar só o título do evento, sem prefixo, para eventos do tipo OTHER', async () => {
      prismaMock.event.findUnique.mockResolvedValue(
        buildEventWithCircuit({ type: 'OTHER', title: 'Retiro de Jovens' }) as never,
      );
      prismaMock.user.findUnique.mockResolvedValue({ name: 'João Coordenador' } as never);
      prismaMock.eventPassenger.count.mockResolvedValue(1);
      prismaMock.eventPassenger.findMany.mockResolvedValue([buildEnrollment()] as never);

      await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING);

      expect(pdfServiceMock.generatePassengerList).toHaveBeenCalledWith(
        expect.objectContaining({ eventTitle: 'Retiro de Jovens' }),
      );
    });

    it('deve usar "Usuário desconhecido" quando o requester não é encontrado', async () => {
      setupHappyPath();
      prismaMock.user.findUnique.mockResolvedValue(null);

      await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING);

      expect(pdfServiceMock.generatePassengerList).toHaveBeenCalledWith(
        expect.objectContaining({ generatedByName: 'Usuário desconhecido' }),
      );
    });

    it('deve retornar congregationCode quando filtrado por congregação', async () => {
      setupHappyPath();
      const user = buildUser({ role: 'CONGREGATION_COORDINATOR', circuitId: CIRCUIT_ID });

      const result = await service.exportPdf(CIRCUIT_ID, EVENT_ID, user, {
        congregationId: CONGREGATION_ID,
        ...BOARDING,
      });

      expect(result.congregationCode).toBe('105478');
    });

    it('não deve retornar congregationCode quando sem filtro de congregação', async () => {
      setupHappyPath();

      const result = await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING);

      expect(result.congregationCode).toBeUndefined();
    });

    it('deve gravar audit log EXPORT com metadados (sem dados de passageiros)', async () => {
      setupHappyPath();

      await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), CARRIER);

      expect(auditLogMock.log).toHaveBeenCalledWith(
        'EXPORT',
        'EventPassengerPdf',
        EVENT_ID,
        USER_ID,
        expect.objectContaining({
          newValues: expect.objectContaining({
            eventId: EVENT_ID,
            circuitId: CIRCUIT_ID,
            variant: 'carrier',
            totalPassengers: 1,
          }),
        }),
      );
    });

    it('não deve interromper o export quando o audit log falha (fire-and-forget)', async () => {
      setupHappyPath();
      auditLogMock.log.mockRejectedValue(new Error('db down'));

      const result = await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING);

      expect(result.buffer).toBeInstanceOf(Buffer);
    });

    it('deve marcar multiDay=false e um único bloco de dia em evento de dia único', async () => {
      setupHappyPath();

      await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING);

      expect(pdfServiceMock.generatePassengerList).toHaveBeenCalledWith(
        expect.objectContaining({ multiDay: false, days: expect.arrayContaining([expect.anything()]) }),
      );
    });

    it('deve agrupar por dia (multiDay=true) e repetir o passageiro nos dias em que vai', async () => {
      prismaMock.event.findUnique.mockResolvedValue(
        buildEventWithCircuit({
          type: 'REGIONAL_CONVENTION',
          eventDays: [
            buildEventDay({ id: DAY_ID_1, dayNumber: 1, label: 'Dia 1 - Sexta' }),
            buildEventDay({ id: DAY_ID_2, dayNumber: 2, label: 'Dia 2 - Sábado' }),
          ],
        }) as never,
      );
      prismaMock.user.findUnique.mockResolvedValue({ name: 'João Coordenador' } as never);
      prismaMock.eventPassenger.count.mockResolvedValue(1);
      // Passageiro inscrito nos dois dias → deve aparecer em ambos os blocos.
      prismaMock.eventPassenger.findMany.mockResolvedValue([
        buildEnrollment({ eventPassengerDays: [{ eventDayId: DAY_ID_1 }, { eventDayId: DAY_ID_2 }] }),
      ] as never);

      await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING);

      const data = pdfServiceMock.generatePassengerList.mock.calls[0]?.[0];
      expect(data?.multiDay).toBe(true);
      expect(data?.days).toHaveLength(2);
      expect(data?.days[0]?.congregations[0]?.passengers[0]?.name).toBe('Ana Maria');
      expect(data?.days[1]?.congregations[0]?.passengers[0]?.name).toBe('Ana Maria');
    });

    it('não deve criar bloco para dia sem inscritos', async () => {
      prismaMock.event.findUnique.mockResolvedValue(
        buildEventWithCircuit({
          type: 'REGIONAL_CONVENTION',
          eventDays: [
            buildEventDay({ id: DAY_ID_1, dayNumber: 1, label: 'Dia 1 - Sexta' }),
            buildEventDay({ id: DAY_ID_2, dayNumber: 2, label: 'Dia 2 - Sábado' }),
          ],
        }) as never,
      );
      prismaMock.user.findUnique.mockResolvedValue({ name: 'João Coordenador' } as never);
      prismaMock.eventPassenger.count.mockResolvedValue(1);
      // Só vai no dia 1 → bloco do dia 2 não deve existir.
      prismaMock.eventPassenger.findMany.mockResolvedValue([
        buildEnrollment({ eventPassengerDays: [{ eventDayId: DAY_ID_1 }] }),
      ] as never);

      await service.exportPdf(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING);

      const data = pdfServiceMock.generatePassengerList.mock.calls[0]?.[0];
      expect(data?.days).toHaveLength(1);
      expect(data?.days[0]?.dayNumber).toBe(1);
    });

    // ── exportXlsx (reusa os fixtures de exportPdf) ──────────────
    describe('exportXlsx', () => {
      it('deve delegar ao XlsxService (e não ao PdfService) e retornar Buffer', async () => {
        setupHappyPath();

        const result = await service.exportXlsx(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING);

        expect(result.buffer).toBeInstanceOf(Buffer);
        expect(xlsxServiceMock.generatePassengerList).toHaveBeenCalledTimes(1);
        expect(pdfServiceMock.generatePassengerList).not.toHaveBeenCalled();
      });

      it('deve montar o PassengerListPdfData correto (variant carrier)', async () => {
        setupHappyPath();

        await service.exportXlsx(CIRCUIT_ID, EVENT_ID, circuitUser(), CARRIER);

        expect(xlsxServiceMock.generatePassengerList).toHaveBeenCalledWith(
          expect.objectContaining({ variant: 'carrier', generatedByName: 'João Coordenador' }),
        );
      });

      it('deve retornar o congregationCode quando filtrado por congregação', async () => {
        setupHappyPath();
        const user = buildUser({ role: 'CONGREGATION_COORDINATOR', circuitId: CIRCUIT_ID });

        const result = await service.exportXlsx(CIRCUIT_ID, EVENT_ID, user, {
          congregationId: CONGREGATION_ID,
          ...BOARDING,
        });

        expect(result.congregationCode).toBe('105478');
      });

      it('deve gravar audit log EXPORT com entityType EventPassengerXlsx e format=xlsx', async () => {
        setupHappyPath();

        await service.exportXlsx(CIRCUIT_ID, EVENT_ID, circuitUser(), CARRIER);

        expect(auditLogMock.log).toHaveBeenCalledWith(
          'EXPORT',
          'EventPassengerXlsx',
          EVENT_ID,
          USER_ID,
          expect.objectContaining({
            newValues: expect.objectContaining({
              eventId: EVENT_ID,
              circuitId: CIRCUIT_ID,
              variant: 'carrier',
              totalPassengers: 1,
              format: 'xlsx',
            }),
          }),
        );
      });

      it('deve lançar NotFoundException quando o evento pertence a outro circuito (mesmo prepare)', async () => {
        prismaMock.event.findUnique.mockResolvedValue(buildEventWithCircuit({ circuitId: 'circuit-2' }) as never);
        const user = buildUser({ role: 'CIRCUIT_COORDINATOR', circuitId: 'circuit-2', congregationId: null });

        await expect(service.exportXlsx(CIRCUIT_ID, EVENT_ID, user, BOARDING)).rejects.toThrow(NotFoundException);
      });

      it('deve lançar ForbiddenException quando role de congregação pede a variante carrier (RG)', async () => {
        prismaMock.event.findUnique.mockResolvedValue(buildEventWithCircuit() as never);
        const user = buildUser({ role: 'CONGREGATION_COORDINATOR', circuitId: CIRCUIT_ID });

        await expect(service.exportXlsx(CIRCUIT_ID, EVENT_ID, user, CARRIER)).rejects.toThrow(ForbiddenException);
      });

      it('deve lançar UnprocessableEntityException quando excede o teto de passageiros', async () => {
        prismaMock.event.findUnique.mockResolvedValue(buildEventWithCircuit() as never);
        prismaMock.eventPassenger.count.mockResolvedValue(2001);

        await expect(service.exportXlsx(CIRCUIT_ID, EVENT_ID, circuitUser(), BOARDING)).rejects.toThrow(
          UnprocessableEntityException,
        );
      });
    });
  });

  describe('participação de congregações (SUC-102)', () => {
    it('deve bloquear inscrição com 403 quando a congregação não participa do evento', async () => {
      prismaMock.event.findUnique.mockResolvedValue({
        ...buildEvent(),
        allCongregations: false,
        participatingCongregations: [{ congregationId: 'outra-cong' }],
      } as never);
      prismaMock.passenger.findUnique.mockResolvedValue({
        id: PASSENGER_ID,
        congregationId: CONGREGATION_ID,
        rgHash: 'rg-hash-1',
        congregation: { circuitId: 'circuit-1' },
      } as never);

      await expect(
        service.create(
          EVENT_ID,
          buildUser({ role: 'CONGREGATION_COORDINATOR', circuitId: 'circuit-1', congregationId: CONGREGATION_ID }),
          { passengerId: PASSENGER_ID },
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
