import {
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { AuditRecorder } from '../audit-log/audit-recorder.service';
import { HashingService } from '../common/hashing/hashing.service';
import type { PrismaClient as PrismaClientType } from '../generated/prisma/client';
import type { UserRole } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import type { UserResponse } from './interfaces/user-response.interface';
import { UsersService } from './users.service';

// ── Constants ────────────────────────────────────────────────────
const CIRCUIT_ID = 'a1b2c3d4-0000-0000-0000-000000000001';
const CONGREGATION_ID = 'b1b2b3b4-0000-0000-0000-000000000001';
const USER_ID = 'u1u2u3u4-0000-0000-0000-000000000001';
const CALLER_ID = 'c1c2c3c4-0000-0000-0000-000000000009';
const FAKE_HASH = '$argon2id$v=19$m=65536,t=3,p=1$fakesalt$fakehash';

// ── Helpers ──────────────────────────────────────────────────────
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
    id: CIRCUIT_ID,
    code: 'SP-019-A',
    name: 'SP-019 A',
    city: 'São Paulo',
    state: 'SP',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function buildCongregation(overrides: Partial<{ id: string; circuitId: string }> = {}): {
  id: string;
  code: string;
  name: string;
  email: string;
  city: string | null;
  isActive: boolean;
  circuitId: string;
  createdAt: Date;
  updatedAt: Date;
} {
  return {
    id: overrides.id ?? CONGREGATION_ID,
    code: '80275',
    name: 'Águas de Março',
    email: 'CONG09480275@jwpub.org',
    city: null,
    isActive: true,
    circuitId: overrides.circuitId ?? CIRCUIT_ID,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function buildUserRaw(
  overrides: Partial<{
    id: string;
    name: string;
    email: string;
    phone: string | null;
    passwordHash: string | null;
    role: UserRole;
    isActive: boolean;
    mustChangePassword: boolean;
    sessionVersion: number;
    circuitId: string;
    congregationId: string | null;
  }> = {},
): {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  passwordHash: string | null;
  role: UserRole;
  isActive: boolean;
  mustChangePassword: boolean;
  sessionVersion: number;
  termsAcceptedAt: Date | null;
  termsVersion: string | null;
  passwordChangedAt: Date | null;
  circuitId: string;
  congregationId: string | null;
  createdAt: Date;
  updatedAt: Date;
} {
  return {
    id: overrides.id ?? USER_ID,
    name: overrides.name ?? 'João Silva',
    email: overrides.email ?? 'joao@example.com',
    phone: overrides.phone ?? null,
    passwordHash: overrides.passwordHash ?? FAKE_HASH,
    role: overrides.role ?? 'CIRCUIT_COORDINATOR',
    isActive: overrides.isActive ?? true,
    mustChangePassword: overrides.mustChangePassword ?? false,
    sessionVersion: overrides.sessionVersion ?? 0,
    termsAcceptedAt: null,
    termsVersion: null,
    passwordChangedAt: null,
    circuitId: overrides.circuitId ?? CIRCUIT_ID,
    congregationId: overrides.congregationId ?? CONGREGATION_ID,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function buildUserResponse(overrides: Partial<UserResponse> = {}): UserResponse {
  return {
    id: overrides.id ?? USER_ID,
    name: overrides.name ?? 'João Silva',
    email: overrides.email ?? 'joao@example.com',
    phone: overrides.phone ?? null,
    role: overrides.role ?? 'CIRCUIT_COORDINATOR',
    isActive: overrides.isActive ?? true,
    mustChangePassword: overrides.mustChangePassword ?? false,
    circuitId: overrides.circuitId ?? CIRCUIT_ID,
    congregationId: overrides.congregationId ?? CONGREGATION_ID,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function buildCaller(overrides: Partial<JwtPayload> = {}): JwtPayload {
  return {
    sub: overrides.sub ?? CALLER_ID,
    email: overrides.email ?? 'coordenador@example.com',
    role: overrides.role ?? 'CIRCUIT_COORDINATOR',
    circuitId: overrides.circuitId ?? CIRCUIT_ID,
    congregationId: overrides.congregationId ?? null,
  };
}

// ── Test Suite ───────────────────────────────────────────────────
describe('UsersService', () => {
  let service: UsersService;
  let prismaMock: DeepMockProxy<PrismaClientType>;
  let hashingMock: jest.Mocked<HashingService>;
  let auditMock: { record: jest.Mock };

  beforeEach(async () => {
    prismaMock = mockDeep<PrismaClientType>();
    prismaMock.$transaction.mockImplementation((run: (tx: typeof prismaMock) => Promise<unknown>) => run(prismaMock));
    hashingMock = {
      hash: jest.fn().mockResolvedValue(FAKE_HASH),
      verify: jest.fn().mockResolvedValue(true),
      needsRehash: jest.fn().mockReturnValue(false),
    } as unknown as jest.Mocked<HashingService>;
    auditMock = { record: jest.fn().mockResolvedValue(undefined) };

    const module = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: HashingService, useValue: hashingMock },
        { provide: AuditRecorder, useValue: auditMock },
      ],
    }).compile();

    service = module.get(UsersService);
  });

  // ── create ────────────────────────────────────────────────────
  describe('create', () => {
    const baseDto = {
      name: 'João Silva',
      email: 'joao@example.com',
      password: 'Senh@123!',
      role: 'CIRCUIT_COORDINATOR' as const,
      congregationId: CONGREGATION_ID,
    };

    it('deve criar um usuario com dados validos', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findUnique.mockResolvedValue(buildCongregation());
      prismaMock.user.findUnique.mockResolvedValue(null);
      prismaMock.user.create.mockResolvedValue(buildUserRaw());

      const result = await service.create(CIRCUIT_ID, baseDto, buildCaller());

      expect(result).toEqual(buildUserResponse());
      expect(result).not.toHaveProperty('passwordHash');
      expect(prismaMock.user.create).toHaveBeenCalledWith({
        data: {
          name: baseDto.name,
          email: baseDto.email,
          phone: null,
          passwordHash: FAKE_HASH,
          role: baseDto.role,
          circuitId: CIRCUIT_ID,
          congregationId: CONGREGATION_ID,
          congregations: {
            create: {
              congregationId: CONGREGATION_ID,
              role: baseDto.role,
            },
          },
          mustChangePassword: true,
        },
      });
    });

    it('deve gravar o e-mail em minúsculas e checar a unicidade com ele, mesmo que o service seja chamado sem o DTO', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findUnique.mockResolvedValue(buildCongregation());
      prismaMock.user.findUnique.mockResolvedValue(null);
      prismaMock.user.create.mockResolvedValue(buildUserRaw());

      await service.create(CIRCUIT_ID, { ...baseDto, email: ' Joao@EXAMPLE.com ' }, buildCaller());

      expect(prismaMock.user.findUnique).toHaveBeenCalledWith({ where: { email: 'joao@example.com' } });
      expect(prismaMock.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ email: 'joao@example.com' }),
      });
    });

    it('deve lancar ConflictException quando o email existe com outra caixa', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findUnique.mockResolvedValue(buildCongregation());
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw());

      await expect(
        service.create(CIRCUIT_ID, { ...baseDto, email: 'JOAO@example.com' }, buildCaller()),
      ).rejects.toThrow(ConflictException);
      expect(prismaMock.user.create).not.toHaveBeenCalled();
    });

    it('deve chamar HashingService.hash com a senha', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findUnique.mockResolvedValue(buildCongregation());
      prismaMock.user.findUnique.mockResolvedValue(null);
      prismaMock.user.create.mockResolvedValue(buildUserRaw());

      await service.create(CIRCUIT_ID, baseDto, buildCaller());

      expect(hashingMock.hash).toHaveBeenCalledWith('Senh@123!');
    });

    it('deve lancar NotFoundException quando circuito nao existe', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(null);

      await expect(service.create(CIRCUIT_ID, baseDto, buildCaller())).rejects.toThrow(NotFoundException);
    });

    it('deve lancar ConflictException quando email ja existe', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findUnique.mockResolvedValue(buildCongregation());
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw());

      await expect(service.create(CIRCUIT_ID, baseDto, buildCaller())).rejects.toThrow(ConflictException);
    });

    it('deve lancar NotFoundException quando congregationId inexistente', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findUnique.mockResolvedValue(null);

      await expect(service.create(CIRCUIT_ID, baseDto, buildCaller())).rejects.toThrow(NotFoundException);
    });

    it('deve lancar UnprocessableEntityException quando congregacao nao pertence ao circuito', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findUnique.mockResolvedValue(buildCongregation({ circuitId: 'outro-circuito-id' }));

      await expect(service.create(CIRCUIT_ID, baseDto, buildCaller())).rejects.toThrow(UnprocessableEntityException);
    });
  });

  describe('create — papel e hierarquia', () => {
    const dto = {
      name: 'João Silva',
      email: 'joao@example.com',
      password: 'Senh@123!',
      role: 'CONGREGATION_ASSISTANT' as const,
      congregationId: CONGREGATION_ID,
    };

    it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'] as const)(
      'deve negar a criação ao papel %s',
      async (role) => {
        await expect(service.create(CIRCUIT_ID, dto, buildCaller({ role }))).rejects.toThrow(ForbiddenException);
        expect(prismaMock.user.create).not.toHaveBeenCalled();
      },
    );

    it('deve negar a criação em outro circuito', async () => {
      await expect(service.create(CIRCUIT_ID, dto, buildCaller({ circuitId: 'outro-circuito' }))).rejects.toThrow(
        ForbiddenException,
      );
      expect(prismaMock.user.create).not.toHaveBeenCalled();
    });

    it('deve negar ao CIRCUIT_ASSISTANT criar conta de CIRCUIT_COORDINATOR', async () => {
      await expect(
        service.create(CIRCUIT_ID, { ...dto, role: 'CIRCUIT_COORDINATOR' }, buildCaller({ role: 'CIRCUIT_ASSISTANT' })),
      ).rejects.toThrow(ForbiddenException);
      expect(prismaMock.user.create).not.toHaveBeenCalled();
    });

    it('deve permitir ao CIRCUIT_ASSISTANT criar os demais papéis', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findUnique.mockResolvedValue(buildCongregation());
      prismaMock.user.findUnique.mockResolvedValue(null);
      prismaMock.user.create.mockResolvedValue(buildUserRaw({ role: 'CONGREGATION_ASSISTANT' }));

      const result = await service.create(CIRCUIT_ID, dto, buildCaller({ role: 'CIRCUIT_ASSISTANT' }));

      expect(result.role).toBe('CONGREGATION_ASSISTANT');
    });
  });

  // ── findByCircuit ─────────────────────────────────────────────
  describe('findByCircuit', () => {
    it('deve retornar lista paginada de usuarios', async () => {
      const users = [buildUserRaw(), buildUserRaw({ id: 'u2', email: 'maria@example.com' })];

      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.user.findMany.mockResolvedValue(users);
      prismaMock.user.count.mockResolvedValue(2);

      const result = await service.findByCircuit(CIRCUIT_ID, buildCaller(), 1, 20);

      expect(result.data).toHaveLength(2);
      expect(result.meta).toEqual({ total: 2, page: 1, limit: 20, totalPages: 1 });
      expect(result.data[0]).not.toHaveProperty('passwordHash');
    });

    it('deve lancar ForbiddenException quando o circuito do path difere do circuito do token', async () => {
      const callerDeOutroCircuito = buildCaller({ circuitId: 'b2c3d4e5-9999-9999-9999-999999999999' });

      await expect(service.findByCircuit(CIRCUIT_ID, callerDeOutroCircuito, 1, 20)).rejects.toThrow(ForbiddenException);
      expect(prismaMock.user.findMany).not.toHaveBeenCalled();
    });

    it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'] as const)(
      'deve negar a listagem ao papel %s, sem consultar usuarios',
      async (role) => {
        await expect(service.findByCircuit(CIRCUIT_ID, buildCaller({ role }), 1, 20)).rejects.toThrow(
          ForbiddenException,
        );
        expect(prismaMock.user.findMany).not.toHaveBeenCalled();
      },
    );

    it('deve calcular totalPages corretamente', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.user.findMany.mockResolvedValue([buildUserRaw()]);
      prismaMock.user.count.mockResolvedValue(45);

      const result = await service.findByCircuit(CIRCUIT_ID, buildCaller(), 1, 20);

      expect(result.meta.totalPages).toBe(3);
    });

    it('deve lancar NotFoundException quando circuito nao existe', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(null);

      await expect(service.findByCircuit(CIRCUIT_ID, buildCaller(), 1, 20)).rejects.toThrow(NotFoundException);
    });
  });

  // ── findOne ───────────────────────────────────────────────────
  describe('findOne', () => {
    it('deve retornar usuario sem passwordHash', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw());

      const result = await service.findOne(USER_ID, buildCaller());

      expect(result).toEqual(buildUserResponse());
      expect(result).not.toHaveProperty('passwordHash');
    });

    it('deve lancar NotFoundException quando usuario nao existe', async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);

      await expect(service.findOne('id-inexistente', buildCaller())).rejects.toThrow(NotFoundException);
    });

    it('deve lancar ForbiddenException quando circuitId do usuario nao coincide', async () => {
      const user = buildUserRaw();
      prismaMock.user.findUnique.mockResolvedValue(user);

      await expect(service.findOne(user.id, buildCaller({ circuitId: 'outro-circuito' }))).rejects.toThrow(
        ForbiddenException,
      );
    });

    it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'])(
      'deve recusar o papel %s antes de ler a conta, mesmo a própria',
      async (role) => {
        const caller = buildCaller({ sub: USER_ID, role, congregationId: CONGREGATION_ID });

        await expect(service.findOne(USER_ID, caller)).rejects.toThrow(ForbiddenException);
        expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
      },
    );
  });

  // ── update ────────────────────────────────────────────────────
  describe('update', () => {
    it('deve gravar o novo e-mail em minúsculas', async () => {
      prismaMock.user.findUnique.mockResolvedValueOnce(buildUserRaw()).mockResolvedValueOnce(null);
      prismaMock.user.update.mockResolvedValue(buildUserRaw({ email: 'novo@example.com' }));

      await service.update(USER_ID, { email: ' Novo@EXAMPLE.com ' }, buildCaller());

      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: { email: 'novo@example.com' },
      });
    });

    it('deve atualizar apenas os campos enviados', async () => {
      const existing = buildUserRaw();
      const updated = buildUserRaw({ name: 'Novo Nome' });

      prismaMock.user.findUnique.mockResolvedValue(existing);
      prismaMock.user.update.mockResolvedValue(updated);

      const result = await service.update(USER_ID, { name: 'Novo Nome' }, buildCaller());

      expect(result.name).toBe('Novo Nome');
      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: { name: 'Novo Nome' },
      });
    });

    it('deve aceitar body vazio sem alterar campos', async () => {
      const existing = buildUserRaw();

      prismaMock.user.findUnique.mockResolvedValue(existing);
      prismaMock.user.update.mockResolvedValue(existing);

      const result = await service.update(USER_ID, {}, buildCaller());

      expect(result).toEqual(buildUserResponse());
      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: {},
      });
    });

    it('deve hashear nova senha quando enviada', async () => {
      const existing = buildUserRaw();
      const updated = buildUserRaw();

      prismaMock.user.findUnique.mockResolvedValue(existing);
      prismaMock.user.update.mockResolvedValue(updated);

      await service.update(USER_ID, { password: 'NovaSenha@123' }, buildCaller());

      expect(hashingMock.hash).toHaveBeenCalledWith('NovaSenha@123');
      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: { passwordHash: FAKE_HASH, mustChangePassword: true, sessionVersion: { increment: 1 } },
      });
    });

    it('deve forcar troca de senha e invalidar sessoes ao resetar senha (admin)', async () => {
      const existing = buildUserRaw();

      prismaMock.user.findUnique.mockResolvedValue(existing);
      prismaMock.user.update.mockResolvedValue(buildUserRaw({ mustChangePassword: true }));

      await service.update(USER_ID, { password: 'NovaSenha@123' }, buildCaller());

      const updateData = (prismaMock.user.update.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
      expect(updateData.mustChangePassword).toBe(true);
      expect(updateData.sessionVersion).toEqual({ increment: 1 });
      expect(prismaMock.session.deleteMany).toHaveBeenCalledWith({ where: { userId: USER_ID } });
      expect(prismaMock.passwordChangeAttempt.deleteMany).toHaveBeenCalledWith({ where: { userId: USER_ID } });
    });

    it('nao deve alterar mustChangePassword nem encerrar sessoes quando update sem senha', async () => {
      const existing = buildUserRaw();
      const updated = buildUserRaw({ name: 'Novo Nome' });

      prismaMock.user.findUnique.mockResolvedValue(existing);
      prismaMock.user.update.mockResolvedValue(updated);

      await service.update(USER_ID, { name: 'Novo Nome' }, buildCaller());

      const updateData = (prismaMock.user.update.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
      expect(updateData).not.toHaveProperty('mustChangePassword');
      expect(updateData).not.toHaveProperty('sessionVersion');
      expect(prismaMock.session.deleteMany).not.toHaveBeenCalled();
      expect(prismaMock.passwordChangeAttempt.deleteMany).not.toHaveBeenCalled();
    });

    it.each([
      ['o papel', { role: 'CIRCUIT_ASSISTANT' as const }],
      ['a congregação', { congregationId: 'c2c2c2c2-0000-0000-0000-000000000002' }],
    ])('deve encerrar as sessões da conta quando muda %s', async (_field, dto) => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw());
      prismaMock.congregation.findUnique.mockResolvedValue(buildCongregation());
      prismaMock.user.update.mockResolvedValue(buildUserRaw(dto));

      await service.update(USER_ID, dto, buildCaller());

      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: { ...dto, sessionVersion: { increment: 1 } },
      });
      expect(prismaMock.session.deleteMany).toHaveBeenCalledWith({ where: { userId: USER_ID } });
    });

    it('deve manter as sessões quando o papel e a congregação enviados são os atuais', async () => {
      const dto = { role: 'CIRCUIT_COORDINATOR' as const, congregationId: CONGREGATION_ID };
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw());
      prismaMock.congregation.findUnique.mockResolvedValue(buildCongregation());
      prismaMock.user.update.mockResolvedValue(buildUserRaw());

      await service.update(USER_ID, dto, buildCaller());

      expect(prismaMock.user.update).toHaveBeenCalledWith({ where: { id: USER_ID }, data: dto });
      expect(prismaMock.session.deleteMany).not.toHaveBeenCalled();
    });

    it('deve validar congregacao ao atualizar congregationId', async () => {
      const existing = buildUserRaw();
      const newCongId = 'c2c2c2c2-0000-0000-0000-000000000002';
      const updated = buildUserRaw({ congregationId: newCongId });

      prismaMock.user.findUnique.mockResolvedValue(existing);
      prismaMock.congregation.findUnique.mockResolvedValue(buildCongregation({ id: newCongId }));
      prismaMock.user.update.mockResolvedValue(updated);

      const result = await service.update(USER_ID, { congregationId: newCongId }, buildCaller());

      expect(result.congregationId).toBe(newCongId);
    });

    it('deve lancar NotFoundException quando usuario nao existe', async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);

      await expect(service.update('id-inexistente', { name: 'Novo' }, buildCaller())).rejects.toThrow(
        NotFoundException,
      );
    });

    it('deve lancar ConflictException quando email duplicado', async () => {
      const existing = buildUserRaw();
      const conflict = buildUserRaw({ id: 'outro-id', email: 'outro@example.com' });

      // findOneRaw
      prismaMock.user.findUnique.mockResolvedValueOnce(existing);
      // ensureEmailUnique
      prismaMock.user.findUnique.mockResolvedValueOnce(conflict);

      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      await expect(service.update(USER_ID, { email: 'outro@example.com' }, buildCaller())).rejects.toThrow(
        ConflictException,
      );
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('userId=outro-id'));
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('outro@example.com');
      warnSpy.mockRestore();
    });

    it('deve lancar UnprocessableEntityException quando congregacao nao pertence ao circuito', async () => {
      const existing = buildUserRaw();

      prismaMock.user.findUnique.mockResolvedValue(existing);
      prismaMock.congregation.findUnique.mockResolvedValue(buildCongregation({ circuitId: 'outro-circuito' }));

      await expect(service.update(USER_ID, { congregationId: CONGREGATION_ID }, buildCaller())).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('deve atualizar campos mesclados (nome + email)', async () => {
      const existing = buildUserRaw();
      const updated = buildUserRaw({ name: 'Novo Nome', email: 'novo@example.com' });

      // findOneRaw
      prismaMock.user.findUnique.mockResolvedValueOnce(existing);
      // ensureEmailUnique
      prismaMock.user.findUnique.mockResolvedValueOnce(null);
      // update
      prismaMock.user.update.mockResolvedValue(updated);

      const result = await service.update(USER_ID, { name: 'Novo Nome', email: 'novo@example.com' }, buildCaller());

      expect(result.name).toBe('Novo Nome');
      expect(result.email).toBe('novo@example.com');
    });
  });

  // ── remove ────────────────────────────────────────────────────
  describe('remove', () => {
    it('deve desativar o usuario (soft-delete)', async () => {
      const existing = buildUserRaw();

      prismaMock.user.findUnique.mockResolvedValue(existing);
      prismaMock.user.update.mockResolvedValue({ ...existing, isActive: false });

      await service.remove(USER_ID, buildCaller());

      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: { isActive: false, sessionVersion: { increment: 1 } },
      });
      expect(prismaMock.session.deleteMany).toHaveBeenCalledWith({ where: { userId: USER_ID } });
    });

    it('deve lancar NotFoundException quando usuario nao existe', async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);

      await expect(service.remove('id-inexistente', buildCaller())).rejects.toThrow(NotFoundException);
    });
  });

  describe('update e remove — papel e hierarquia', () => {
    const TARGET_ID = 'target-user';

    it.each(['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'] as const)(
      'deve negar as duas ações ao papel %s, mesmo sobre a própria conta',
      async (role) => {
        const caller = buildCaller({ role });

        await expect(service.update(USER_ID, { name: 'Novo' }, caller)).rejects.toThrow(ForbiddenException);
        await expect(service.remove(USER_ID, caller)).rejects.toThrow(ForbiddenException);
        expect(prismaMock.user.update).not.toHaveBeenCalled();
      },
    );

    it('deve negar as duas ações sobre conta de outro circuito', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw({ id: TARGET_ID, circuitId: 'outro-circuito' }));

      await expect(service.update(TARGET_ID, { name: 'Novo' }, buildCaller())).rejects.toThrow(ForbiddenException);
      await expect(service.remove(TARGET_ID, buildCaller())).rejects.toThrow(ForbiddenException);
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    });

    it('deve negar ao CIRCUIT_ASSISTANT alterar ou desativar o CIRCUIT_COORDINATOR', async () => {
      const caller = buildCaller({ role: 'CIRCUIT_ASSISTANT' });
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw({ id: TARGET_ID, role: 'CIRCUIT_COORDINATOR' }));

      await expect(service.update(TARGET_ID, { name: 'Novo' }, caller)).rejects.toThrow(ForbiddenException);
      await expect(service.remove(TARGET_ID, caller)).rejects.toThrow(ForbiddenException);
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    });

    it.each(['CIRCUIT_ASSISTANT', 'CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'] as const)(
      'deve negar ao CIRCUIT_ASSISTANT promover %s a CIRCUIT_COORDINATOR',
      async (role) => {
        prismaMock.user.findUnique.mockResolvedValue(buildUserRaw({ id: TARGET_ID, role }));

        await expect(
          service.update(TARGET_ID, { role: 'CIRCUIT_COORDINATOR' }, buildCaller({ role: 'CIRCUIT_ASSISTANT' })),
        ).rejects.toThrow(ForbiddenException);
        expect(prismaMock.user.update).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT'],
      ['CIRCUIT_ASSISTANT', 'CONGREGATION_COORDINATOR'],
    ] as const)('deve negar a %s mudar o próprio papel', async (role, newRole) => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw({ role }));

      await expect(service.update(USER_ID, { role: newRole }, buildCaller({ sub: USER_ID, role }))).rejects.toThrow(
        ForbiddenException,
      );
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    });

    it('deve aceitar o próprio papel repetido no corpo, porque nada muda', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw());
      prismaMock.user.update.mockResolvedValue(buildUserRaw({ name: 'Novo' }));

      const result = await service.update(USER_ID, { name: 'Novo', role: 'CIRCUIT_COORDINATOR' }, buildCaller());

      expect(result.name).toBe('Novo');
    });

    it('deve travar a conta antes de ler o papel do alvo', async () => {
      const calls: string[] = [];
      prismaMock.$queryRaw.mockImplementation((() => {
        calls.push('lock');
        return Promise.resolve([]);
      }) as never);
      prismaMock.user.findUnique.mockImplementation((() => {
        calls.push('read');
        return Promise.resolve(buildUserRaw());
      }) as never);
      prismaMock.user.update.mockResolvedValue(buildUserRaw());

      await service.update(USER_ID, { name: 'Novo' }, buildCaller());
      await service.remove(USER_ID, buildCaller());

      expect(calls).toEqual(['lock', 'read', 'lock', 'read']);
    });

    it('deve levar o papel novo a todos os vínculos de congregação da conta', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw({ id: TARGET_ID, role: 'CONGREGATION_ASSISTANT' }));
      prismaMock.user.update.mockResolvedValue(buildUserRaw({ id: TARGET_ID, role: 'CONGREGATION_COORDINATOR' }));

      await service.update(TARGET_ID, { role: 'CONGREGATION_COORDINATOR' }, buildCaller());

      expect(prismaMock.userCongregation.updateMany).toHaveBeenCalledWith({
        where: { userId: TARGET_ID },
        data: { role: 'CONGREGATION_COORDINATOR' },
      });
    });

    it('deve lançar 422 ao dar papel de congregação a conta sem congregação', async () => {
      const target = { ...buildUserRaw({ id: TARGET_ID, role: 'CIRCUIT_ASSISTANT' }), congregationId: null };
      prismaMock.user.findUnique.mockResolvedValue(target);

      await expect(service.update(TARGET_ID, { role: 'CONGREGATION_ASSISTANT' }, buildCaller())).rejects.toThrow(
        UnprocessableEntityException,
      );
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    });
  });

  describe('própria conta', () => {
    it('deve recusar a troca da própria senha e a desativação da própria conta', async () => {
      const caller = buildCaller({ sub: USER_ID });

      await expect(service.update(USER_ID, { password: 'OutraSenha@123' }, caller)).rejects.toThrow(ForbiddenException);
      await expect(service.remove(USER_ID, caller)).rejects.toThrow(ForbiddenException);

      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });
  });

  // ── findByEmailForAuth ───────────────────────────────────────
  describe('findByEmailForAuth', () => {
    it('deve retornar usuario com passwordHash quando existe', async () => {
      const raw = buildUserRaw();
      prismaMock.user.findUnique.mockResolvedValue(raw);

      const result = await service.findByEmailForAuth('joao@example.com');

      expect(result).not.toBeNull();
      expect(result!.passwordHash).toBe(FAKE_HASH);
      expect(result!.id).toBe(USER_ID);
      expect(result!.email).toBe('joao@example.com');
    });

    it.each(['JOAO@example.com', 'Joao@Example.COM', '  joao@example.com '])(
      'deve achar a conta com o e-mail digitado como %j, buscando sempre em minúsculas',
      async (typed) => {
        prismaMock.user.findUnique.mockResolvedValue(buildUserRaw());

        const result = await service.findByEmailForAuth(typed);

        expect(result?.id).toBe(USER_ID);
        expect(prismaMock.user.findUnique).toHaveBeenCalledWith({ where: { email: 'joao@example.com' } });
      },
    );

    it('deve retornar null quando nao existe', async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);

      const result = await service.findByEmailForAuth('naoexiste@example.com');

      expect(result).toBeNull();
    });
  });

  // ── findByEmail ───────────────────────────────────────────────
  describe('findByEmail', () => {
    it('deve buscar em minúsculas, qualquer que seja a caixa digitada', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw());

      await service.findByEmail('JOAO@Example.com');

      expect(prismaMock.user.findUnique).toHaveBeenCalledWith({ where: { email: 'joao@example.com' } });
    });

    it('deve retornar usuario quando existe', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw());

      const result = await service.findByEmail('joao@example.com');

      expect(result).toEqual(buildUserResponse());
    });

    it('deve retornar null quando nao existe', async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);

      const result = await service.findByEmail('naoexiste@example.com');

      expect(result).toBeNull();
    });
  });

  describe('visibilidade de phone e perfil próprio (SUC-62)', () => {
    it('deve exibir phone de terceiros em findOne quando o chamador tem papel de circuito', async () => {
      const otherId = 'u9u9u9u9-0000-0000-0000-000000000099';
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw({ id: otherId, phone: '11987654321' }));

      const result = await service.findOne(otherId, buildCaller({ sub: USER_ID, role: 'CIRCUIT_ASSISTANT' }));

      expect(result.phone).toBe('11987654321');
    });

    it('deve retornar o próprio phone em findMe', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw({ phone: '11911112222' }));
      const caller = buildCaller({ sub: USER_ID, role: 'CONGREGATION_ASSISTANT', congregationId: CONGREGATION_ID });

      const me = await service.findMe(caller);

      expect(me.phone).toBe('11911112222');
    });

    it('deve lançar NotFoundException em findMe quando o usuário não existe', async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);

      await expect(service.findMe(buildCaller({ sub: USER_ID }))).rejects.toThrow(NotFoundException);
    });

    it('deve atualizar phone em updateMe', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw({ phone: '11911112222' }));
      prismaMock.user.update.mockResolvedValue(buildUserRaw({ phone: '19998887766' }));
      const caller = buildCaller({ sub: USER_ID, role: 'CONGREGATION_ASSISTANT', congregationId: CONGREGATION_ID });

      const updated = await service.updateMe({ phone: '19998887766' }, caller);

      expect(updated.phone).toBe('19998887766');
      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: { phone: '19998887766' },
      });
    });

    it('deve atualizar apenas name em updateMe sem tocar em phone', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw({ name: 'Marcos Oliveira', phone: '11911112222' }));
      prismaMock.user.update.mockResolvedValue(buildUserRaw({ name: 'Marcos A. Oliveira', phone: '11911112222' }));

      const updated = await service.updateMe({ name: 'Marcos A. Oliveira' }, buildCaller({ sub: USER_ID }));

      expect(updated.name).toBe('Marcos A. Oliveira');
      expect(updated.phone).toBe('11911112222');
      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: { name: 'Marcos A. Oliveira' },
      });
      expect(auditMock.record).toHaveBeenCalledWith(prismaMock, {
        action: 'UPDATE',
        entity: 'User',
        entityId: USER_ID,
        userId: USER_ID,
        oldValues: expect.objectContaining({ name: 'Marcos Oliveira' }),
        newValues: expect.objectContaining({ name: 'Marcos A. Oliveira' }),
      });
    });

    it('deve atualizar name e phone juntos em updateMe', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw({ name: 'Marcos Oliveira', phone: '11911112222' }));
      prismaMock.user.update.mockResolvedValue(buildUserRaw({ name: 'Marcos Silva', phone: null }));

      const updated = await service.updateMe({ name: 'Marcos Silva', phone: null }, buildCaller({ sub: USER_ID }));

      expect(updated.name).toBe('Marcos Silva');
      expect(updated.phone).toBeNull();
      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: { name: 'Marcos Silva', phone: null },
      });
      expect(auditMock.record).toHaveBeenCalledWith(prismaMock, {
        action: 'UPDATE',
        entity: 'User',
        entityId: USER_ID,
        userId: USER_ID,
        oldValues: expect.objectContaining({ name: 'Marcos Oliveira', phone: '11911112222' }),
        newValues: expect.objectContaining({ name: 'Marcos Silva', phone: null }),
      });
    });

    it('deve limpar phone em updateMe quando recebe null', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw({ phone: '11911112222' }));
      prismaMock.user.update.mockResolvedValue(buildUserRaw({ phone: null }));

      const updated = await service.updateMe({ phone: null }, buildCaller({ sub: USER_ID }));

      expect(updated.phone).toBeNull();
      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: { phone: null },
      });
    });

    it('deve lançar NotFoundException em updateMe quando o usuário não existe', async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);

      await expect(service.updateMe({ phone: '19998887766' }, buildCaller({ sub: USER_ID }))).rejects.toThrow(
        NotFoundException,
      );
    });

    it('não deve gravar no banco em updateMe quando phone é omitido', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw({ phone: '11911112222' }));
      const caller = buildCaller({ sub: USER_ID, role: 'CONGREGATION_COORDINATOR', congregationId: CONGREGATION_ID });

      const result = await service.updateMe({}, caller);

      expect(result.phone).toBe('11911112222');
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    });

    it('não deve gravar nem auditar campos inalterados em updateMe', async () => {
      prismaMock.user.findUnique.mockResolvedValue(buildUserRaw({ name: 'Marcos Oliveira', phone: '11911112222' }));
      prismaMock.user.update.mockResolvedValue(buildUserRaw({ name: 'Marcos Oliveira', phone: '19998887766' }));

      await service.updateMe({ name: 'Marcos Oliveira', phone: '11911112222' }, buildCaller({ sub: USER_ID }));
      expect(prismaMock.user.update).not.toHaveBeenCalled();
      expect(auditMock.record).not.toHaveBeenCalled();

      await service.updateMe({ name: 'Marcos Oliveira', phone: '19998887766' }, buildCaller({ sub: USER_ID }));
      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: USER_ID },
        data: { phone: '19998887766' },
      });
      expect(auditMock.record).toHaveBeenCalledWith(prismaMock, {
        action: 'UPDATE',
        entity: 'User',
        entityId: USER_ID,
        userId: USER_ID,
        oldValues: expect.objectContaining({ phone: '11911112222' }),
        newValues: expect.objectContaining({ phone: '19998887766' }),
      });
    });

    it('deve gravar phone em create e alterar/limpar em update', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(buildCircuit());
      prismaMock.congregation.findUnique.mockResolvedValue(buildCongregation());
      prismaMock.user.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(buildUserRaw({ phone: '11987654321' }));
      prismaMock.user.create.mockResolvedValue(buildUserRaw({ phone: '11987654321' }));
      prismaMock.user.update.mockResolvedValue(buildUserRaw({ phone: null }));

      const created = await service.create(
        CIRCUIT_ID,
        {
          name: 'João Silva',
          email: 'joao@example.com',
          password: 'Password@123',
          role: 'CIRCUIT_COORDINATOR',
          congregationId: CONGREGATION_ID,
          phone: '11987654321',
        },
        buildCaller({ sub: USER_ID }),
      );
      expect(created.phone).toBe('11987654321');

      const updated = await service.update(USER_ID, { phone: null }, buildCaller({ sub: USER_ID }));
      expect(updated.phone).toBeNull();
      expect(prismaMock.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: USER_ID },
          data: { phone: null },
        }),
      );
    });
  });
});
