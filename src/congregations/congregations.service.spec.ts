import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import type { PrismaClient as PrismaClientType } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CongregationsService } from './congregations.service';
import type { CongregationResponse } from './interfaces/congregation-response.interface';

// ── Types ────────────────────────────────────────────────────────
interface PrismaCongregation extends CongregationResponse {
  isActive: boolean;
}

// ── Helpers ──────────────────────────────────────────────────────
function buildPrismaCongregation(overrides: Partial<PrismaCongregation> = {}): PrismaCongregation {
  return {
    id: overrides.id ?? 'c1c2c3c4-0000-0000-0000-000000000001',
    code: overrides.code ?? '80275',
    name: overrides.name ?? 'Águas de Março',
    email: overrides.email ?? 'CONG09480275@jwpub.org',
    city: overrides.city ?? null,
    isActive: overrides.isActive ?? true,
    circuitId: overrides.circuitId ?? 'a1b2c3d4-0000-0000-0000-000000000001',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function buildExpectedResponse(overrides: Partial<CongregationResponse> = {}): CongregationResponse {
  return {
    id: overrides.id ?? 'c1c2c3c4-0000-0000-0000-000000000001',
    code: overrides.code ?? '80275',
    name: overrides.name ?? 'Águas de Março',
    email: overrides.email ?? 'CONG09480275@jwpub.org',
    city: overrides.city ?? null,
    circuitId: overrides.circuitId ?? 'a1b2c3d4-0000-0000-0000-000000000001',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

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
    id: 'a1b2c3d4-0000-0000-0000-000000000001',
    code: 'SP-019-A',
    name: 'SP-019 A',
    city: 'São Paulo',
    state: 'SP',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

const CIRCUIT_ID = 'a1b2c3d4-0000-0000-0000-000000000001';

function buildUser(overrides: Partial<JwtPayload> = {}): JwtPayload {
  return {
    sub: 'u1u2u3u4-0000-0000-0000-000000000001',
    email: 'user@example.com',
    role: overrides.role ?? 'CIRCUIT_COORDINATOR',
    circuitId: overrides.circuitId ?? CIRCUIT_ID,
    congregationId: overrides.congregationId ?? null,
  };
}

// ── Test Suite ───────────────────────────────────────────────────
describe('CongregationsService', () => {
  let service: CongregationsService;
  let prismaMock: DeepMockProxy<PrismaClientType>;
  let auditRecorder: { record: jest.Mock };

  beforeEach(async () => {
    prismaMock = mockDeep<PrismaClientType>();
    prismaMock.$transaction.mockImplementation((fn: (tx: PrismaClientType) => Promise<unknown>) => fn(prismaMock));

    const module = await Test.createTestingModule({
      providers: [
        CongregationsService,
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: AuditRecorder, useValue: { record: jest.fn().mockResolvedValue(undefined) } },
      ],
    }).compile();

    service = module.get(CongregationsService);
    auditRecorder = module.get(AuditRecorder);
  });

  // ── create ────────────────────────────────────────────────────
  describe('create', () => {
    const circuitId = 'a1b2c3d4-0000-0000-0000-000000000001';
    const dto = { code: '80275', name: 'Águas de Março', email: 'CONG09480275@jwpub.org' };

    it('deve criar uma congregação com dados válidos', async () => {
      const prismaRow = buildPrismaCongregation();
      const user = buildUser();

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findFirst.mockResolvedValue(null);
      prismaMock.congregation.create.mockResolvedValue(prismaRow);

      const result = await service.create(circuitId, dto, user);

      expect(result).toEqual(buildExpectedResponse());
      expect(result).not.toHaveProperty('isActive');
      expect(prismaMock.congregation.create).toHaveBeenCalledWith({
        data: {
          code: dto.code,
          name: dto.name,
          email: dto.email,
          city: undefined,
          circuitId,
        },
      });
      expect(auditRecorder.record).toHaveBeenCalledWith(
        prismaMock,
        expect.objectContaining({
          action: 'CREATE',
          entity: 'Congregation',
          entityId: expect.any(String),
          userId: user.sub,
          newValues: expect.any(Object),
        }),
      );
    });

    it('deve lançar NotFoundException quando o circuito não existe', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(null);

      await expect(service.create(circuitId, dto, buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar ConflictException quando o code já existe', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findFirst.mockResolvedValue(buildPrismaCongregation());

      await expect(service.create(circuitId, dto, buildUser())).rejects.toThrow(ConflictException);
    });

    it('deve lançar ConflictException quando o email já existe', async () => {
      const existingWithDifferentCode = buildPrismaCongregation({ code: '99999' });

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findFirst.mockResolvedValue(existingWithDifferentCode);

      await expect(service.create(circuitId, dto, buildUser())).rejects.toThrow(ConflictException);
    });
  });

  // ── findByCircuit ─────────────────────────────────────────────
  describe('findByCircuit', () => {
    const circuitId = 'a1b2c3d4-0000-0000-0000-000000000001';

    it('deve retornar lista paginada de congregações sem isActive', async () => {
      const prismaRows = [
        buildPrismaCongregation(),
        buildPrismaCongregation({ id: 'c1c2c3c4-0000-0000-0000-000000000002', code: '87577' }),
      ];

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findMany.mockResolvedValue(prismaRows);
      prismaMock.congregation.count.mockResolvedValue(2);

      const result = await service.findByCircuit(circuitId, buildUser({ circuitId }), 1, 20);

      expect(result.data).toHaveLength(2);
      expect(result.data[0]).not.toHaveProperty('isActive');
      expect(result.meta).toEqual({
        total: 2,
        page: 1,
        limit: 20,
        totalPages: 1,
      });
    });

    it('deve calcular totalPages corretamente', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findMany.mockResolvedValue([buildPrismaCongregation()]);
      prismaMock.congregation.count.mockResolvedValue(45);

      const result = await service.findByCircuit(circuitId, buildUser({ circuitId }), 1, 20);

      expect(result.meta.totalPages).toBe(3);
    });

    it('deve lançar NotFoundException quando o circuito não existe', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(null);

      await expect(service.findByCircuit(circuitId, buildUser({ circuitId }), 1, 20)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('deve lançar ForbiddenException quando o circuito do path difere do circuito do token', async () => {
      const userDeOutroCircuito = buildUser({ circuitId: 'b2c3d4e5-9999-9999-9999-999999999999' });

      await expect(service.findByCircuit(circuitId, userDeOutroCircuito, 1, 20)).rejects.toThrow(ForbiddenException);
      expect(prismaMock.congregation.findMany).not.toHaveBeenCalled();
    });
  });

  // ── findOne ───────────────────────────────────────────────────
  describe('findOne', () => {
    it('deve retornar a congregação sem isActive quando ela existe e está ativa', async () => {
      const prismaRow = buildPrismaCongregation();

      prismaMock.congregation.findFirst.mockResolvedValue(prismaRow);

      const result = await service.findOne(prismaRow.id, buildUser());

      expect(result).toEqual(buildExpectedResponse());
      expect(result).not.toHaveProperty('isActive');
      expect(prismaMock.congregation.findFirst).toHaveBeenCalledWith({
        where: { id: prismaRow.id, isActive: true },
      });
    });

    it('deve lançar NotFoundException quando a congregação não existe', async () => {
      prismaMock.congregation.findFirst.mockResolvedValue(null);

      await expect(service.findOne('id-inexistente', buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar NotFoundException quando a congregação está inativa', async () => {
      prismaMock.congregation.findFirst.mockResolvedValue(null);

      await expect(service.findOne('id-inativo', buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar ForbiddenException quando circuitId do usuário não coincide', async () => {
      const congregation = buildPrismaCongregation();
      prismaMock.congregation.findFirst.mockResolvedValue(congregation);

      await expect(service.findOne(congregation.id, buildUser({ circuitId: 'outro-circuito' }))).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  // ── update ────────────────────────────────────────────────────
  describe('update', () => {
    it('deve atualizar apenas os campos enviados', async () => {
      const existing = buildPrismaCongregation();
      const updated = buildPrismaCongregation({ name: 'Novo Nome' });
      const user = buildUser();

      prismaMock.congregation.findFirst.mockResolvedValue(existing);
      prismaMock.congregation.update.mockResolvedValue(updated);

      const result = await service.update(existing.id, { name: 'Novo Nome' }, user);

      expect(result.name).toBe('Novo Nome');
      expect(result).not.toHaveProperty('isActive');
      expect(prismaMock.congregation.update).toHaveBeenCalledWith({
        where: { id: existing.id },
        data: { name: 'Novo Nome' },
      });
      expect(auditRecorder.record).toHaveBeenCalledWith(
        prismaMock,
        expect.objectContaining({
          action: 'UPDATE',
          entity: 'Congregation',
          entityId: existing.id,
          userId: user.sub,
          oldValues: expect.any(Object),
          newValues: expect.any(Object),
        }),
      );
    });

    it('deve aceitar body vazio sem alterar campos', async () => {
      const existing = buildPrismaCongregation();

      prismaMock.congregation.findFirst.mockResolvedValue(existing);
      prismaMock.congregation.update.mockResolvedValue(existing);

      const result = await service.update(existing.id, {}, buildUser());

      expect(result).toEqual(buildExpectedResponse());
      expect(prismaMock.congregation.update).toHaveBeenCalledWith({
        where: { id: existing.id },
        data: {},
      });
    });

    it('deve lançar NotFoundException quando a congregação não existe', async () => {
      prismaMock.congregation.findFirst.mockResolvedValue(null);

      await expect(service.update('id-inexistente', { name: 'Novo' }, buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve lançar ConflictException quando code já pertence a outra congregação', async () => {
      const existing = buildPrismaCongregation();
      const conflict = buildPrismaCongregation({ id: 'outro-id', code: '99999' });

      prismaMock.congregation.findFirst.mockResolvedValueOnce(existing).mockResolvedValueOnce(conflict);

      await expect(service.update(existing.id, { code: '99999' }, buildUser())).rejects.toThrow(ConflictException);
    });

    it('deve lançar ConflictException quando email já pertence a outra congregação', async () => {
      const existing = buildPrismaCongregation();
      const conflict = buildPrismaCongregation({ id: 'outro-id', email: 'outro@email.com' });

      prismaMock.congregation.findFirst.mockResolvedValueOnce(existing).mockResolvedValueOnce(conflict);

      await expect(service.update(existing.id, { email: 'outro@email.com' }, buildUser())).rejects.toThrow(
        ConflictException,
      );
    });
  });

  // ── remove ────────────────────────────────────────────────────
  describe('remove', () => {
    it('deve desativar a congregação (soft-delete)', async () => {
      const existing = buildPrismaCongregation();
      const user = buildUser();

      prismaMock.congregation.findFirst.mockResolvedValue(existing);
      prismaMock.congregation.update.mockResolvedValue({ ...existing, isActive: false });

      await service.remove(existing.id, user);

      expect(prismaMock.congregation.update).toHaveBeenCalledWith({
        where: { id: existing.id },
        data: { isActive: false },
      });
      expect(auditRecorder.record).toHaveBeenCalledWith(
        prismaMock,
        expect.objectContaining({
          action: 'DEACTIVATE',
          entity: 'Congregation',
          entityId: existing.id,
          userId: user.sub,
          oldValues: expect.objectContaining({ isActive: true }),
          newValues: expect.objectContaining({ isActive: false }),
        }),
      );
    });

    it('deve lançar NotFoundException quando a congregação não existe', async () => {
      prismaMock.congregation.findFirst.mockResolvedValue(null);

      await expect(service.remove('id-inexistente', buildUser())).rejects.toThrow(NotFoundException);
    });
  });

  it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'] as const)(
    'isola leitura individual para %s',
    async (role) => {
      const congregation = buildPrismaCongregation();
      prismaMock.congregation.findFirst.mockResolvedValue(congregation);

      await expect(service.findOne(congregation.id, buildUser({ role, congregationId: 'outra' }))).rejects.toThrow(
        ForbiddenException,
      );
      await expect(
        service.findOne(congregation.id, buildUser({ role, congregationId: congregation.id })),
      ).resolves.toMatchObject({ id: congregation.id });
    },
  );

  it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'] as const)(
    'bloqueia gestão e listagem de congregações para %s',
    async (role) => {
      const congregation = buildPrismaCongregation();
      const user = buildUser({ role, congregationId: congregation.id });

      await expect(
        service.create(CIRCUIT_ID, { code: '31245', name: 'Centro', email: 'centro@example.com' }, user),
      ).rejects.toThrow(ForbiddenException);
      await expect(service.findByCircuit(CIRCUIT_ID, user, 1, 20)).rejects.toThrow(ForbiddenException);
      await expect(service.update(congregation.id, { name: 'Outro nome' }, user)).rejects.toThrow(ForbiddenException);
      await expect(service.remove(congregation.id, user)).rejects.toThrow(ForbiddenException);

      expect(prismaMock.congregation.create).not.toHaveBeenCalled();
      expect(prismaMock.congregation.findMany).not.toHaveBeenCalled();
      expect(prismaMock.congregation.update).not.toHaveBeenCalled();
    },
  );
});
