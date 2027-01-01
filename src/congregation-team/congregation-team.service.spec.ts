import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { EmailSender } from '../common/email/email-sender';
import { UserRole } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { CongregationTeamService } from './congregation-team.service';

const CIRCUIT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CIRCUIT_ID = '22222222-2222-4222-8222-222222222222';
const CONG_A_ID = '44444444-4444-4444-8444-444444444444';
const CONG_B_ID = '55555555-5555-4555-8555-555555555555';

const congACoord: JwtPayload = {
  sub: 'user-coord-a',
  email: 'coord@conga.test',
  role: UserRole.CONGREGATION_COORDINATOR,
  circuitId: CIRCUIT_ID,
  congregationId: CONG_A_ID,
  sessionVersion: 0,
};

const congNullCoord: JwtPayload = {
  sub: 'user-coord-null',
  email: 'null@conga.test',
  role: UserRole.CONGREGATION_COORDINATOR,
  circuitId: CIRCUIT_ID,
  congregationId: null,
  sessionVersion: 0,
};

describe('CongregationTeamService', () => {
  let service: CongregationTeamService;
  let prismaClient: {
    congregation: { findUnique: jest.Mock };
    user: { findUnique: jest.Mock; findFirst: jest.Mock; update: jest.Mock; updateMany: jest.Mock };
    userCongregation: { deleteMany: jest.Mock; findFirst: jest.Mock };
    invitation: { findFirst: jest.Mock; create: jest.Mock; updateMany: jest.Mock; updateManyAndReturn: jest.Mock };
    session: { deleteMany: jest.Mock };
    $executeRaw: jest.Mock;
    $transaction: jest.Mock;
  };
  let emailSender: { send: jest.Mock };
  let auditRecorder: { record: jest.Mock; recordMany: jest.Mock };

  beforeEach(async () => {
    auditRecorder = {
      record: jest.fn().mockResolvedValue(undefined),
      recordMany: jest.fn().mockResolvedValue(undefined),
    };
    prismaClient = {
      congregation: { findUnique: jest.fn() },
      user: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      userCongregation: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      invitation: {
        findFirst: jest.fn(),
        create: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        updateManyAndReturn: jest.fn().mockResolvedValue([]),
      },
      session: { deleteMany: jest.fn() },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn((cb: (tx: typeof prismaClient) => Promise<unknown>) => cb(prismaClient)),
    };

    emailSender = { send: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CongregationTeamService,
        { provide: PrismaService, useValue: { client: prismaClient } },
        { provide: EmailSender, useValue: emailSender },
        { provide: AuditRecorder, useValue: auditRecorder },
        {
          provide: ConfigService,
          useValue: { get: jest.fn((key: string) => (key === 'FRONTEND_URL' ? 'http://localhost:3000' : undefined)) },
        },
      ],
    }).compile();

    service = module.get(CongregationTeamService);
  });

  describe('getTeam', () => {
    it('retorna congregação, coordenador, assistente e convite pendente', async () => {
      prismaClient.congregation.findUnique.mockResolvedValue({
        id: CONG_A_ID,
        name: 'Jardim Paulista',
        code: '31245',
        circuitId: CIRCUIT_ID,
      });
      prismaClient.user.findUnique.mockResolvedValue({
        id: congACoord.sub,
        name: 'Ana Souza',
        email: congACoord.email,
        phone: '19999990000',
        createdAt: new Date('2026-09-21T10:00:00Z'),
      });
      prismaClient.user.findFirst.mockResolvedValue(null);
      prismaClient.invitation.findFirst.mockResolvedValue(null);

      const team = await service.getTeam(CONG_A_ID, congACoord);

      expect(team.congregation).toEqual({ id: CONG_A_ID, name: 'Jardim Paulista', code: '31245' });
      expect(team.coordinator?.name).toBe('Ana Souza');
      expect(team.assistant).toBeNull();
      expect(team.pendingInvitation).toBeNull();
    });

    it('lança 404 para congregação inexistente e 403 para outra congregação ou outro circuito', async () => {
      prismaClient.congregation.findUnique.mockResolvedValueOnce(null);
      await expect(service.getTeam(CONG_A_ID, congACoord)).rejects.toThrow(NotFoundException);

      prismaClient.congregation.findUnique.mockResolvedValueOnce({
        id: CONG_B_ID,
        name: 'Cambuí',
        code: '31246',
        circuitId: CIRCUIT_ID,
      });
      await expect(service.getTeam(CONG_B_ID, congACoord)).rejects.toThrow(ForbiddenException);

      prismaClient.congregation.findUnique.mockResolvedValueOnce({
        id: CONG_A_ID,
        name: 'Externa',
        code: '99999',
        circuitId: OTHER_CIRCUIT_ID,
      });
      await expect(service.getTeam(CONG_A_ID, congACoord)).rejects.toThrow(ForbiddenException);

      prismaClient.congregation.findUnique.mockResolvedValueOnce({
        id: CONG_A_ID,
        name: 'Jardim Paulista',
        code: '31245',
        circuitId: CIRCUIT_ID,
      });
      await expect(service.getTeam(CONG_A_ID, congNullCoord)).rejects.toThrow(ForbiddenException);
    });
  });

  describe('promoteAssistant', () => {
    beforeEach(() => {
      prismaClient.congregation.findUnique.mockResolvedValue({
        id: CONG_A_ID,
        name: 'Jardim Paulista',
        code: '31245',
        circuitId: CIRCUIT_ID,
      });
    });

    it('cria convite de assistente com lock transacional, envia e-mail e grava audit log', async () => {
      prismaClient.user.findFirst.mockResolvedValue(null);
      prismaClient.invitation.findFirst.mockResolvedValue(null);
      prismaClient.user.findUnique.mockResolvedValue(null);
      prismaClient.invitation.create.mockResolvedValue({
        id: 'inv-1',
        name: 'Paulo Lima',
        email: 'paulo@email.com',
        phone: '19998123344',
        role: UserRole.CONGREGATION_ASSISTANT,
        congregationId: CONG_A_ID,
        expiresAt: new Date('2026-12-23T12:00:00Z'),
        createdAt: new Date('2026-12-16T12:00:00Z'),
        createdBy: { name: 'Ana Souza' },
      });

      const result = await service.promoteAssistant(CONG_A_ID, congACoord, {
        name: 'Paulo Lima',
        email: 'PAULO@EMAIL.COM',
        phone: '19998123344',
      });

      expect(result.email).toBe('paulo@email.com');
      expect(prismaClient.$executeRaw).toHaveBeenCalledTimes(1);
      expect(auditRecorder.record).toHaveBeenCalledTimes(1);
      expect(auditRecorder.record).toHaveBeenCalledWith(prismaClient, expect.anything());
      expect(emailSender.send).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'paulo@email.com',
          text: expect.stringContaining('como assistente da congregação Jardim Paulista'),
        }),
      );
    });

    it('não falha com 500 se o provedor de e-mail falhar após commit', async () => {
      prismaClient.user.findFirst.mockResolvedValue(null);
      prismaClient.invitation.findFirst.mockResolvedValue(null);
      prismaClient.user.findUnique.mockResolvedValue(null);
      prismaClient.invitation.create.mockResolvedValue({
        id: 'inv-1',
        name: 'Paulo Lima',
        email: 'paulo@email.com',
        phone: null,
        role: UserRole.CONGREGATION_ASSISTANT,
        congregationId: CONG_A_ID,
        expiresAt: new Date('2026-12-23T12:00:00Z'),
        createdAt: new Date('2026-12-16T12:00:00Z'),
        createdBy: { name: 'Ana Souza' },
      });
      emailSender.send.mockRejectedValueOnce(new Error('SMTP indisponível'));

      const result = await service.promoteAssistant(CONG_A_ID, congACoord, {
        name: 'Paulo Lima',
        email: 'paulo@email.com',
      });

      expect(result.id).toBe('inv-1');
    });

    it('recusa com 409 se já houver assistente ativo, convite pendente ou e-mail cadastrado', async () => {
      prismaClient.user.findFirst.mockResolvedValueOnce({ id: 'assist-1' });
      prismaClient.invitation.findFirst.mockResolvedValueOnce(null);
      prismaClient.user.findUnique.mockResolvedValueOnce(null);

      await expect(
        service.promoteAssistant(CONG_A_ID, congACoord, { name: 'Paulo', email: 'paulo@email.com' }),
      ).rejects.toThrow(ConflictException);

      prismaClient.user.findFirst.mockResolvedValueOnce(null);
      prismaClient.invitation.findFirst.mockResolvedValueOnce({ id: 'inv-1' });
      prismaClient.user.findUnique.mockResolvedValueOnce(null);

      await expect(
        service.promoteAssistant(CONG_A_ID, congACoord, { name: 'Paulo', email: 'paulo@email.com' }),
      ).rejects.toThrow(ConflictException);

      prismaClient.user.findFirst.mockResolvedValueOnce(null);
      prismaClient.invitation.findFirst.mockResolvedValueOnce(null);
      prismaClient.user.findUnique.mockResolvedValueOnce({ id: 'user-existing' });

      await expect(
        service.promoteAssistant(CONG_A_ID, congACoord, { name: 'Paulo', email: 'paulo@email.com' }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('resendAssistantInvitation', () => {
    beforeEach(() => {
      prismaClient.congregation.findUnique.mockResolvedValue({
        id: CONG_A_ID,
        name: 'Jardim Paulista',
        code: '31245',
        circuitId: CIRCUIT_ID,
      });
    });

    it('rotaciona token, grava audit log e reenvia e-mail para convite pendente', async () => {
      prismaClient.user.findFirst.mockResolvedValue(null);
      prismaClient.invitation.findFirst.mockResolvedValue({
        id: 'inv-1',
        name: 'Paulo Lima',
        email: 'paulo@email.com',
        phone: null,
        expiresAt: new Date('2026-12-23T12:00:00Z'),
        createdAt: new Date('2026-12-16T12:00:00Z'),
        createdBy: { name: 'Ana Souza' },
      });
      prismaClient.user.findUnique.mockResolvedValue(null);

      const res = await service.resendAssistantInvitation(CONG_A_ID, congACoord);

      expect(res.id).toBe('inv-1');
      expect(prismaClient.$executeRaw).toHaveBeenCalledTimes(1);
      expect(prismaClient.invitation.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'inv-1', usedAt: null, revokedAt: null, declinedAt: null },
        }),
      );
      expect(auditRecorder.record).toHaveBeenCalledTimes(1);
      expect(auditRecorder.record).toHaveBeenCalledWith(prismaClient, expect.anything());
      expect(emailSender.send).toHaveBeenCalledTimes(1);
    });

    it('lança 404 quando não há convite pendente e 409 quando há assistente ativo ou e-mail já cadastrado', async () => {
      prismaClient.user.findFirst.mockResolvedValueOnce(null);
      prismaClient.invitation.findFirst.mockResolvedValueOnce(null);
      await expect(service.resendAssistantInvitation(CONG_A_ID, congACoord)).rejects.toThrow(NotFoundException);

      prismaClient.user.findFirst.mockResolvedValueOnce({ id: 'assist-1' });
      prismaClient.invitation.findFirst.mockResolvedValueOnce(null);
      await expect(service.resendAssistantInvitation(CONG_A_ID, congACoord)).rejects.toThrow(ConflictException);

      prismaClient.user.findFirst.mockResolvedValueOnce(null);
      prismaClient.invitation.findFirst.mockResolvedValueOnce({
        id: 'inv-1',
        name: 'Paulo Lima',
        email: 'paulo@email.com',
        phone: null,
        expiresAt: new Date('2026-12-23T12:00:00Z'),
        createdAt: new Date('2026-12-16T12:00:00Z'),
        createdBy: { name: 'Ana Souza' },
      });
      prismaClient.user.findUnique.mockResolvedValueOnce({ id: 'user-existing' });
      await expect(service.resendAssistantInvitation(CONG_A_ID, congACoord)).rejects.toThrow(ConflictException);
    });
  });

  describe('removeAssistant', () => {
    beforeEach(() => {
      prismaClient.congregation.findUnique.mockResolvedValue({
        id: CONG_A_ID,
        name: 'Jardim Paulista',
        code: '31245',
        circuitId: CIRCUIT_ID,
      });
    });

    it('desativa o assistente com lock, incrementa sessionVersion, apaga sessões e grava audit log', async () => {
      prismaClient.user.findFirst.mockResolvedValue({ id: 'assist-1' });

      await service.removeAssistant(CONG_A_ID, congACoord);

      expect(prismaClient.$executeRaw).toHaveBeenCalledTimes(1);
      expect(prismaClient.user.updateMany).toHaveBeenCalledWith({
        where: { id: 'assist-1', isActive: true },
        data: { isActive: false, sessionVersion: { increment: 1 } },
      });
      expect(prismaClient.session.deleteMany).toHaveBeenCalledWith({ where: { userId: 'assist-1' } });
      expect(auditRecorder.record).toHaveBeenCalledTimes(1);
      expect(auditRecorder.record).toHaveBeenCalledWith(prismaClient, expect.anything());
    });

    it('lança 404 quando não há assistente ativo', async () => {
      prismaClient.user.findFirst.mockResolvedValue(null);

      await expect(service.removeAssistant(CONG_A_ID, congACoord)).rejects.toThrow(NotFoundException);
    });
  });

  describe('revokeAssistantInvitation', () => {
    beforeEach(() => {
      prismaClient.congregation.findUnique.mockResolvedValue({
        id: CONG_A_ID,
        name: 'Jardim Paulista',
        code: '31245',
        circuitId: CIRCUIT_ID,
      });
    });

    it('revoga o convite pendente com lock e grava audit log', async () => {
      prismaClient.invitation.findFirst.mockResolvedValue({ id: 'inv-1' });

      await service.revokeAssistantInvitation(CONG_A_ID, congACoord);

      expect(prismaClient.$executeRaw).toHaveBeenCalledTimes(1);
      expect(prismaClient.invitation.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'inv-1', usedAt: null, revokedAt: null, declinedAt: null },
          data: { revokedAt: expect.any(Date) },
        }),
      );
      expect(auditRecorder.record).toHaveBeenCalledTimes(1);
      expect(auditRecorder.record).toHaveBeenCalledWith(prismaClient, expect.anything());
    });

    it('lança 404 quando não há convite pendente', async () => {
      prismaClient.invitation.findFirst.mockResolvedValue(null);

      await expect(service.revokeAssistantInvitation(CONG_A_ID, congACoord)).rejects.toThrow(NotFoundException);
    });
  });
});
