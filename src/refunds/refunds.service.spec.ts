import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { PDF_CONTENT_TYPE, XLSX_CONTENT_TYPE } from '../common/export/export.constants';
import { PdfService } from '../common/pdf/pdf.service';
import { XlsxService } from '../common/xlsx/xlsx.service';
import { EventStatus, UserRole } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { RefundsService } from './refunds.service';

const decimal = (value: number): { toFixed: (digits: number) => string } => ({
  toFixed: (digits: number) => value.toFixed(digits),
});

const CIRCUIT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CIRCUIT_ID = '22222222-2222-4222-8222-222222222222';
const EVENT_ID = '33333333-3333-4333-8333-333333333333';
const CONG_A_ID = '44444444-4444-4444-8444-444444444444';
const CONG_B_ID = '55555555-5555-4555-8555-555555555555';
const CONG_C_ID = '77777777-7777-4777-8777-777777777777';
const REFUND_ID = '66666666-6666-4666-8666-666666666666';

const circuitCoordinator: JwtPayload = {
  sub: 'user-circuit',
  email: 'coord@circuit.test',
  role: UserRole.CIRCUIT_COORDINATOR,
  circuitId: CIRCUIT_ID,
  congregationId: null,
  sessionVersion: 0,
};

const congACoordinator: JwtPayload = {
  sub: 'user-cong-a',
  email: 'coord@conga.test',
  role: UserRole.CONGREGATION_COORDINATOR,
  circuitId: CIRCUIT_ID,
  congregationId: CONG_A_ID,
  sessionVersion: 0,
};

const congUserWithoutCongregation: JwtPayload = {
  sub: 'user-cong-null',
  email: 'null@cong.test',
  role: UserRole.CONGREGATION_COORDINATOR,
  circuitId: CIRCUIT_ID,
  congregationId: null,
  sessionVersion: 0,
};

describe('RefundsService', () => {
  let service: RefundsService;
  let prismaClient: {
    event: { findUnique: jest.Mock };
    congregation: { findUnique: jest.Mock };
    eventPassenger: { findMany: jest.Mock; aggregate: jest.Mock };
    refund: {
      groupBy: jest.Mock;
      findMany: jest.Mock;
      findUnique: jest.Mock;
      create: jest.Mock;
      delete: jest.Mock;
      aggregate: jest.Mock;
    };
    user: { findUnique: jest.Mock };
    $executeRaw: jest.Mock;
    $transaction: jest.Mock;
  };
  let pdfService: { generateRefundsSummaryPdf: jest.Mock };
  let xlsxService: { generateRefundsSummary: jest.Mock };
  let auditRecorder: { record: jest.Mock; recordExport: jest.Mock };

  beforeEach(async () => {
    auditRecorder = {
      record: jest.fn().mockResolvedValue(undefined),
      recordExport: jest.fn().mockResolvedValue(undefined),
    };
    prismaClient = {
      event: { findUnique: jest.fn() },
      congregation: { findUnique: jest.fn() },
      eventPassenger: { findMany: jest.fn(), aggregate: jest.fn() },
      refund: {
        groupBy: jest.fn(),
        findMany: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        delete: jest.fn(),
        aggregate: jest.fn(),
      },
      user: { findUnique: jest.fn() },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn((cb: (tx: typeof prismaClient) => Promise<unknown>) => cb(prismaClient)),
    };

    pdfService = { generateRefundsSummaryPdf: jest.fn().mockResolvedValue(Buffer.from('pdf')) };
    xlsxService = { generateRefundsSummary: jest.fn().mockResolvedValue(Buffer.from('xlsx')) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RefundsService,
        { provide: PrismaService, useValue: { client: prismaClient } },
        { provide: AuditRecorder, useValue: auditRecorder },
        { provide: PdfService, useValue: pdfService },
        { provide: XlsxService, useValue: xlsxService },
      ],
    }).compile();

    service = module.get(RefundsService);
  });

  describe('getSummary', () => {
    it('calcula totais, percentuais e status por congregação, filtrando congregações sem pagamento', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });
      prismaClient.eventPassenger.findMany.mockResolvedValue([
        { congregationId: CONG_A_ID, paidAmount: decimal(100), congregation: { name: 'Jardim Paulista' } },
        { congregationId: CONG_A_ID, paidAmount: decimal(50), congregation: { name: 'Jardim Paulista' } },
        { congregationId: CONG_B_ID, paidAmount: decimal(200), congregation: { name: 'Cambuí' } },
        { congregationId: CONG_B_ID, paidAmount: decimal(0), congregation: { name: 'Cambuí' } },
        { congregationId: CONG_C_ID, paidAmount: decimal(0), congregation: { name: 'Sousas' } },
      ]);
      prismaClient.refund.groupBy.mockResolvedValue([
        { congregationId: CONG_A_ID, _sum: { amount: decimal(150) } },
        { congregationId: CONG_B_ID, _sum: { amount: decimal(0.5) } },
      ]);

      const summary = await service.getSummary(EVENT_ID, circuitCoordinator);

      expect(summary.totals).toEqual({
        affectedPassengers: 5,
        affectedCongregations: 3,
        paidPassengers: 3,
        totalReceived: '350.00',
        totalRefunded: '150.50',
        totalPending: '199.50',
        refundedPercentage: 43,
        totalCongregations: 2,
        settledCongregations: 1,
      });
      expect(summary.congregations).toEqual([
        {
          congregationId: CONG_B_ID,
          congregationName: 'Cambuí',
          totalPassengers: 2,
          paidPassengers: 1,
          totalReceived: '200.00',
          totalRefunded: '0.50',
          pendingAmount: '199.50',
          refundedPercentage: 1,
          status: 'IN_PROGRESS',
        },
        {
          congregationId: CONG_A_ID,
          congregationName: 'Jardim Paulista',
          totalPassengers: 2,
          paidPassengers: 2,
          totalReceived: '150.00',
          totalRefunded: '150.00',
          pendingAmount: '0.00',
          refundedPercentage: 100,
          status: 'REFUNDED',
        },
      ]);
    });

    it('limita percentual parcial em 99% quando ainda resta saldo pendente', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });
      prismaClient.eventPassenger.findMany.mockResolvedValue([
        { congregationId: CONG_A_ID, paidAmount: decimal(1000), congregation: { name: 'Jardim Paulista' } },
      ]);
      prismaClient.refund.groupBy.mockResolvedValue([{ congregationId: CONG_A_ID, _sum: { amount: decimal(999.99) } }]);

      const summary = await service.getSummary(EVENT_ID, circuitCoordinator);

      expect(summary.congregations[0]?.refundedPercentage).toBe(99);
      expect(summary.congregations[0]?.status).toBe('IN_PROGRESS');
    });

    it('recusa evento que não está cancelado com 422', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.OPEN,
      });

      await expect(service.getSummary(EVENT_ID, circuitCoordinator)).rejects.toThrow(UnprocessableEntityException);
    });

    it('recusa evento de outro circuito com 403', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: OTHER_CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });

      await expect(service.getSummary(EVENT_ID, circuitCoordinator)).rejects.toThrow(ForbiddenException);
    });

    it('recusa papel de congregação com congregationId nulo com 403', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });

      await expect(service.getSummary(EVENT_ID, congUserWithoutCongregation)).rejects.toThrow(ForbiddenException);
    });

    it('restringe a consulta à própria congregação para papel de congregação', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });
      prismaClient.eventPassenger.findMany.mockResolvedValue([]);
      prismaClient.refund.groupBy.mockResolvedValue([]);

      await service.getSummary(EVENT_ID, congACoordinator);

      expect(prismaClient.eventPassenger.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { eventId: EVENT_ID, congregationId: CONG_A_ID },
        }),
      );
      expect(prismaClient.refund.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { eventId: EVENT_ID, congregationId: CONG_A_ID },
        }),
      );
    });
  });

  describe('findByEvent', () => {
    it('lista devoluções filtradas por congregação para papel de circuito', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });
      prismaClient.congregation.findUnique.mockResolvedValue({ circuitId: CIRCUIT_ID });
      prismaClient.refund.findMany.mockResolvedValue([
        {
          id: REFUND_ID,
          eventId: EVENT_ID,
          congregationId: CONG_A_ID,
          congregation: { name: 'Jardim Paulista' },
          amount: decimal(50),
          refundedAt: new Date('2026-10-10T12:00:00.000Z'),
          observations: null,
          registeredById: circuitCoordinator.sub,
          createdAt: new Date('2026-10-10T12:00:00.000Z'),
        },
      ]);

      const result = await service.findByEvent(EVENT_ID, circuitCoordinator, { congregationId: CONG_A_ID });

      expect(result).toHaveLength(1);
      expect(result[0]?.amount).toBe('50.00');
      expect(prismaClient.refund.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { eventId: EVENT_ID, congregationId: CONG_A_ID },
        }),
      );
    });

    it('recusa papel de congregação consultando outra congregação com 403', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });

      await expect(service.findByEvent(EVENT_ID, congACoordinator, { congregationId: CONG_B_ID })).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('lança 404 quando circuito filtra por congregação de outro circuito', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });
      prismaClient.congregation.findUnique.mockResolvedValue({ circuitId: OTHER_CIRCUIT_ID });

      await expect(service.findByEvent(EVENT_ID, circuitCoordinator, { congregationId: CONG_B_ID })).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('create', () => {
    const pastIso = '2026-10-10T12:00:00.000Z';

    it('registra devolução parcial com lock transacional e grava audit log', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });
      prismaClient.congregation.findUnique.mockResolvedValue({
        id: CONG_A_ID,
        name: 'Jardim Paulista',
        circuitId: CIRCUIT_ID,
      });
      prismaClient.eventPassenger.aggregate.mockResolvedValue({ _sum: { paidAmount: decimal(200) } });
      prismaClient.refund.aggregate.mockResolvedValue({ _sum: { amount: decimal(50) } });
      prismaClient.refund.create.mockResolvedValue({
        id: REFUND_ID,
        eventId: EVENT_ID,
        congregationId: CONG_A_ID,
        congregation: { name: 'Jardim Paulista' },
        amount: decimal(100),
        refundedAt: new Date(pastIso),
        observations: 'Pix lote 1',
        registeredById: congACoordinator.sub,
        createdAt: new Date(pastIso),
      });

      const result = await service.create(EVENT_ID, congACoordinator, {
        congregationId: CONG_A_ID,
        amount: 100,
        refundedAt: pastIso,
        observations: '  Pix lote 1  ',
      });

      expect(result.amount).toBe('100.00');
      expect(result.congregationName).toBe('Jardim Paulista');
      expect(prismaClient.$executeRaw).toHaveBeenCalledTimes(1);
      expect(auditRecorder.record).toHaveBeenCalledTimes(1);
      expect(auditRecorder.record).toHaveBeenCalledWith(prismaClient, expect.anything());
    });

    it('recusa valor maior que o saldo pendente com 422', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });
      prismaClient.congregation.findUnique.mockResolvedValue({
        id: CONG_A_ID,
        name: 'Jardim Paulista',
        circuitId: CIRCUIT_ID,
      });
      prismaClient.eventPassenger.aggregate.mockResolvedValue({ _sum: { paidAmount: decimal(100) } });
      prismaClient.refund.aggregate.mockResolvedValue({ _sum: { amount: decimal(60) } });

      await expect(
        service.create(EVENT_ID, circuitCoordinator, {
          congregationId: CONG_A_ID,
          amount: 40.01,
          refundedAt: pastIso,
        }),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('recusa congregação sem pagamentos recebidos com 422', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });
      prismaClient.congregation.findUnique.mockResolvedValue({
        id: CONG_A_ID,
        name: 'Jardim Paulista',
        circuitId: CIRCUIT_ID,
      });
      prismaClient.eventPassenger.aggregate.mockResolvedValue({ _sum: { paidAmount: null } });
      prismaClient.refund.aggregate.mockResolvedValue({ _sum: { amount: null } });

      await expect(
        service.create(EVENT_ID, circuitCoordinator, {
          congregationId: CONG_A_ID,
          amount: 10,
          refundedAt: pastIso,
        }),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('recusa congregação já quitada com 422', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });
      prismaClient.congregation.findUnique.mockResolvedValue({
        id: CONG_A_ID,
        name: 'Jardim Paulista',
        circuitId: CIRCUIT_ID,
      });
      prismaClient.eventPassenger.aggregate.mockResolvedValue({ _sum: { paidAmount: decimal(100) } });
      prismaClient.refund.aggregate.mockResolvedValue({ _sum: { amount: decimal(100) } });

      await expect(
        service.create(EVENT_ID, circuitCoordinator, {
          congregationId: CONG_A_ID,
          amount: 1,
          refundedAt: pastIso,
        }),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('recusa data inválida com 400 e data futura com 422', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });
      prismaClient.congregation.findUnique.mockResolvedValue({
        id: CONG_A_ID,
        name: 'Jardim Paulista',
        circuitId: CIRCUIT_ID,
      });

      await expect(
        service.create(EVENT_ID, circuitCoordinator, {
          congregationId: CONG_A_ID,
          amount: 10,
          refundedAt: 'not-a-date',
        }),
      ).rejects.toThrow(BadRequestException);

      const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

      await expect(
        service.create(EVENT_ID, circuitCoordinator, {
          congregationId: CONG_A_ID,
          amount: 10,
          refundedAt: futureIso,
        }),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('lança 404 para congregação inexistente ou de outro circuito', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });
      prismaClient.congregation.findUnique.mockResolvedValue({
        id: CONG_B_ID,
        name: 'Externa',
        circuitId: OTHER_CIRCUIT_ID,
      });

      await expect(
        service.create(EVENT_ID, circuitCoordinator, {
          congregationId: CONG_B_ID,
          amount: 10,
          refundedAt: pastIso,
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('recusa papel de congregação tentando registrar em outra congregação ou sem congregação com 403', async () => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });

      await expect(
        service.create(EVENT_ID, congACoordinator, {
          congregationId: CONG_B_ID,
          amount: 10,
          refundedAt: pastIso,
        }),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        service.create(EVENT_ID, congUserWithoutCongregation, {
          congregationId: CONG_A_ID,
          amount: 10,
          refundedAt: pastIso,
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('remove', () => {
    it('remove devolução existente e grava audit log', async () => {
      prismaClient.refund.findUnique.mockResolvedValue({
        id: REFUND_ID,
        eventId: EVENT_ID,
        congregationId: CONG_A_ID,
        amount: decimal(50),
        refundedAt: new Date('2026-10-10T12:00:00.000Z'),
        observations: null,
        event: { circuitId: CIRCUIT_ID, status: EventStatus.CANCELLED },
      });

      await service.remove(REFUND_ID, circuitCoordinator);

      expect(prismaClient.refund.delete).toHaveBeenCalledWith({ where: { id: REFUND_ID } });
      expect(auditRecorder.record).toHaveBeenCalledTimes(1);
      expect(auditRecorder.record).toHaveBeenCalledWith(prismaClient, expect.anything());
    });

    it('recusa papel de congregação, mesmo na própria, sem consultar nem apagar', async () => {
      await expect(service.remove(REFUND_ID, congACoordinator)).rejects.toThrow(ForbiddenException);

      expect(prismaClient.refund.findUnique).not.toHaveBeenCalled();
      expect(prismaClient.refund.delete).not.toHaveBeenCalled();
    });

    it('lança 404 quando devolução não existe', async () => {
      prismaClient.refund.findUnique.mockResolvedValue(null);

      await expect(service.remove(REFUND_ID, circuitCoordinator)).rejects.toThrow(NotFoundException);
    });

    it('recusa remoção de outro circuito com 403 e evento aberto com 422', async () => {
      prismaClient.refund.findUnique.mockResolvedValueOnce({
        id: REFUND_ID,
        eventId: EVENT_ID,
        congregationId: CONG_A_ID,
        amount: decimal(50),
        refundedAt: new Date('2026-10-10T12:00:00.000Z'),
        observations: null,
        event: { circuitId: OTHER_CIRCUIT_ID, status: EventStatus.CANCELLED },
      });

      await expect(service.remove(REFUND_ID, circuitCoordinator)).rejects.toThrow(ForbiddenException);

      prismaClient.refund.findUnique.mockResolvedValueOnce({
        id: REFUND_ID,
        eventId: EVENT_ID,
        congregationId: CONG_A_ID,
        amount: decimal(50),
        refundedAt: new Date('2026-10-10T12:00:00.000Z'),
        observations: null,
        event: { circuitId: CIRCUIT_ID, status: EventStatus.OPEN },
      });

      await expect(service.remove(REFUND_ID, circuitCoordinator)).rejects.toThrow(UnprocessableEntityException);
    });
  });

  describe('exportSummary', () => {
    beforeEach(() => {
      prismaClient.event.findUnique.mockResolvedValue({
        id: EVENT_ID,
        title: 'Assembleia',
        circuitId: CIRCUIT_ID,
        status: EventStatus.CANCELLED,
      });
      prismaClient.eventPassenger.findMany.mockResolvedValue([]);
      prismaClient.refund.groupBy.mockResolvedValue([]);
      prismaClient.user.findUnique.mockResolvedValue({ name: 'Marcos' });
    });

    it('exporta XLSX por padrão sem consultar o evento duas vezes', async () => {
      const result = await service.exportSummary(EVENT_ID, circuitCoordinator, {});

      expect(result.contentType).toBe(XLSX_CONTENT_TYPE);
      expect(result.filename).toBe(`devolucoes-${EVENT_ID}.xlsx`);
      expect(xlsxService.generateRefundsSummary).toHaveBeenCalledTimes(1);
      expect(prismaClient.event.findUnique).toHaveBeenCalledTimes(1);
    });

    it('exporta PDF quando format=pdf', async () => {
      const result = await service.exportSummary(EVENT_ID, circuitCoordinator, { format: 'pdf' });

      expect(result.contentType).toBe(PDF_CONTENT_TYPE);
      expect(result.filename).toBe(`devolucoes-${EVENT_ID}.pdf`);
      expect(pdfService.generateRefundsSummaryPdf).toHaveBeenCalledTimes(1);
    });

    it('registra a exportação e não devolve o arquivo se o registro falhar', async () => {
      auditRecorder.recordExport.mockRejectedValue(new Error('sem registro'));

      await expect(service.exportSummary(EVENT_ID, circuitCoordinator, {})).rejects.toThrow('sem registro');
      expect(auditRecorder.recordExport).toHaveBeenCalledWith({
        entity: 'RefundsSummary',
        entityId: EVENT_ID,
        userId: circuitCoordinator.sub,
        metadata: { eventId: EVENT_ID, circuitId: CIRCUIT_ID, format: 'xlsx', totalCongregations: 0 },
      });
    });
  });
});
