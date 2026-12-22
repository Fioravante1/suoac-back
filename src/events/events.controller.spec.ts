import {
  ForbiddenException,
  HttpStatus,
  RequestMethod,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { FastifyReply } from 'fastify';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { EventsController } from './events.controller';
import { EventsService } from './events.service';
import type { EventResponse, EventWithDaysResponse } from './interfaces/event-response.interface';

// ── Helpers ──────────────────────────────────────────────────────
const circuitId = 'a1b2c3d4-0000-0000-0000-000000000001';
const CIRCUIT_ID = circuitId;
const userId = 'u1u2u3u4-0000-0000-0000-000000000001';
const eventId = 'e1e2e3e4-0000-0000-0000-000000000001';

function buildEvent(overrides: Partial<EventResponse> = {}): EventResponse {
  return {
    id: overrides.id ?? eventId,
    title: overrides.title ?? 'Assembleia SP 2026',
    type: overrides.type ?? 'ASSEMBLY',
    ticketPrice: overrides.ticketPrice ?? '25.00',
    status: overrides.status ?? 'DRAFT',
    allCongregations: overrides.allCongregations ?? true,
    congregationIds: overrides.congregationIds ?? [],
    registrationDeadline: new Date('2026-06-01T00:00:00Z'),
    paymentDeadline: new Date('2026-06-15T00:00:00Z'),
    publishedAt: overrides.publishedAt ?? null,
    registrationClosedAt: overrides.registrationClosedAt ?? null,
    cancelledAt: null,
    cancelledBy: null,
    venue: overrides.venue ?? 'Salão Central',
    address: overrides.address ?? 'Rua das Flores, 100',
    city: overrides.city ?? 'São Paulo',
    state: overrides.state ?? 'SP',
    observations: overrides.observations ?? null,
    circuitId: overrides.circuitId ?? circuitId,
    createdById: overrides.createdById ?? userId,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function buildEventWithDays(overrides: Partial<EventResponse> = {}): EventWithDaysResponse {
  return { ...buildEvent(overrides), days: [] };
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
describe('EventsController', () => {
  let controller: EventsController;
  let serviceMock: jest.Mocked<EventsService>;

  beforeEach(async () => {
    serviceMock = {
      create: jest.fn(),
      duplicate: jest.fn(),
      findByCircuit: jest.fn(),
      findCurrent: jest.fn(),
      findOne: jest.fn(),
      update: jest.fn(),
      transitionStatus: jest.fn(),
      cancel: jest.fn(),
      remove: jest.fn(),
    } as unknown as jest.Mocked<EventsService>;

    const module = await Test.createTestingModule({
      controllers: [EventsController],
      providers: [{ provide: EventsService, useValue: serviceMock }],
    }).compile();

    controller = module.get(EventsController);
  });

  // ── create ────────────────────────────────────────────────────
  describe('create', () => {
    const dto = {
      title: 'Assembleia SP 2026',
      type: 'ASSEMBLY' as const,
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
    };

    it('deve delegar a criação ao service e retornar o resultado', async () => {
      const expected = buildEventWithDays();
      serviceMock.create.mockResolvedValue(expected);

      const result = await controller.create(circuitId, buildUser(), dto);

      expect(result).toEqual(expected);
      expect(serviceMock.create).toHaveBeenCalledWith(circuitId, buildUser(), dto);
    });

    it('deve propagar NotFoundException do service', async () => {
      serviceMock.create.mockRejectedValue(new NotFoundException('Circuito não encontrado'));

      await expect(controller.create(circuitId, buildUser(), dto as never)).rejects.toThrow(NotFoundException);
    });

    it('deve propagar UnprocessableEntityException do service', async () => {
      serviceMock.create.mockRejectedValue(new UnprocessableEntityException('endDate é obrigatório'));

      await expect(controller.create(circuitId, buildUser(), dto as never)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });
  });

  // ── findByCircuit ─────────────────────────────────────────────
  describe('findByCircuit', () => {
    it('deve delegar a listagem ao service com paginação padrão', async () => {
      const expected = {
        data: [buildEventWithDays()],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      };
      serviceMock.findByCircuit.mockResolvedValue(expected);

      const result = await controller.findByCircuit(circuitId, {}, buildUser());

      expect(result).toEqual(expected);
      expect(serviceMock.findByCircuit).toHaveBeenCalledWith(circuitId, 1, 20, buildUser(), undefined);
    });

    it('deve passar parâmetros de paginação customizados', async () => {
      const expected = {
        data: [],
        meta: { total: 0, page: 2, limit: 10, totalPages: 0 },
      };
      serviceMock.findByCircuit.mockResolvedValue(expected);

      const result = await controller.findByCircuit(circuitId, { page: 2, limit: 10 }, buildUser());

      expect(result).toEqual(expected);
      expect(serviceMock.findByCircuit).toHaveBeenCalledWith(circuitId, 2, 10, buildUser(), undefined);
    });
  });

  // ── findCurrent ───────────────────────────────────────────────
  describe('findCurrent', () => {
    function buildReply(): FastifyReply {
      return { status: jest.fn() } as unknown as FastifyReply;
    }

    it('deve devolver o evento atual com o status padrão', async () => {
      const expected = buildEventWithDays({ status: 'OPEN' });
      const reply = buildReply();
      serviceMock.findCurrent.mockResolvedValue(expected);

      const result = await controller.findCurrent(circuitId, buildUser(), reply);

      expect(result).toEqual(expected);
      expect(reply.status).not.toHaveBeenCalled();
    });

    it('deve responder 204 sem corpo quando o circuito não tem evento atual', async () => {
      const reply = buildReply();
      serviceMock.findCurrent.mockResolvedValue(null);

      const result = await controller.findCurrent(circuitId, buildUser(), reply);

      expect(result).toBeUndefined();
      expect(reply.status).toHaveBeenCalledWith(204);
    });

    it('deve repassar o usuário completo ao service', async () => {
      serviceMock.findCurrent.mockResolvedValue(null);

      await controller.findCurrent(circuitId, buildUser(), buildReply());

      expect(serviceMock.findCurrent).toHaveBeenCalledWith(circuitId, buildUser());
    });
  });

  // ── findOne ───────────────────────────────────────────────────
  describe('findOne', () => {
    it('deve delegar a busca ao service e retornar o resultado', async () => {
      const expected = buildEventWithDays();
      serviceMock.findOne.mockResolvedValue(expected);

      const result = await controller.findOne(eventId, buildUser());

      expect(result).toEqual(expected);
      expect(serviceMock.findOne).toHaveBeenCalledWith(eventId, buildUser());
    });

    it('deve propagar NotFoundException do service', async () => {
      serviceMock.findOne.mockRejectedValue(new NotFoundException('Evento não encontrado'));

      await expect(controller.findOne('id-inexistente', buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve propagar ForbiddenException do service', async () => {
      serviceMock.findOne.mockRejectedValue(
        new ForbiddenException('Sem permissão para acessar recursos de outro circuito'),
      );

      await expect(controller.findOne(eventId, buildUser({ circuitId: 'outro-circuito' }))).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  // ── update ────────────────────────────────────────────────────
  describe('update', () => {
    it('deve delegar a atualização ao service e retornar o resultado', async () => {
      const updated = buildEvent({ title: 'Novo Título' });
      serviceMock.update.mockResolvedValue(updated);

      const result = await controller.update(eventId, { title: 'Novo Título' }, buildUser());

      expect(result).toEqual(updated);
      expect(serviceMock.update).toHaveBeenCalledWith(eventId, { title: 'Novo Título' }, buildUser());
    });

    it('deve propagar UnprocessableEntityException do service', async () => {
      serviceMock.update.mockRejectedValue(
        new UnprocessableEntityException('Campos não editáveis no status FINISHED: title'),
      );

      await expect(controller.update(eventId, { title: 'Teste' }, buildUser())).rejects.toThrow(
        UnprocessableEntityException,
      );
    });
  });

  // ── transitionStatus ──────────────────────────────────────────
  describe('transitionStatus', () => {
    it('deve delegar a transição ao service e retornar o resultado', async () => {
      const updated = buildEvent({ status: 'OPEN' });
      serviceMock.transitionStatus.mockResolvedValue(updated);

      const result = await controller.transitionStatus(eventId, { status: 'OPEN' }, buildUser());

      expect(result).toEqual(updated);
      expect(serviceMock.transitionStatus).toHaveBeenCalledWith(eventId, { status: 'OPEN' }, buildUser());
    });

    it('deve propagar UnprocessableEntityException do service', async () => {
      serviceMock.transitionStatus.mockRejectedValue(
        new UnprocessableEntityException('Transição inválida: DRAFT → CLOSED'),
      );

      await expect(controller.transitionStatus(eventId, { status: 'CLOSED' }, buildUser())).rejects.toThrow(
        UnprocessableEntityException,
      );
    });
  });

  // ── cancel ───────────────────────────────────────────────────
  describe('cancel', () => {
    it('deve delegar o cancelamento ao service e retornar o resultado', async () => {
      const expected = buildEvent({ status: 'CANCELLED' });
      serviceMock.cancel.mockResolvedValue(expected);

      const result = await controller.cancel(eventId, buildUser());

      expect(result).toEqual(expected);
      expect(serviceMock.cancel).toHaveBeenCalledWith(eventId, buildUser());
    });

    it('deve propagar NotFoundException do service', async () => {
      serviceMock.cancel.mockRejectedValue(new NotFoundException('Evento não encontrado'));

      await expect(controller.cancel('id-inexistente', buildUser())).rejects.toThrow(NotFoundException);
    });
  });

  // ── remove ────────────────────────────────────────────────────
  describe('remove', () => {
    it('deve delegar a remoção ao service', async () => {
      serviceMock.remove.mockResolvedValue(undefined);

      await controller.remove(eventId, buildUser());

      expect(serviceMock.remove).toHaveBeenCalledWith(eventId, buildUser());
    });

    it('deve propagar NotFoundException do service', async () => {
      serviceMock.remove.mockRejectedValue(new NotFoundException('Evento não encontrado'));

      await expect(controller.remove('id-inexistente', buildUser())).rejects.toThrow(NotFoundException);
    });

    it('deve propagar UnprocessableEntityException do service', async () => {
      serviceMock.remove.mockRejectedValue(
        new UnprocessableEntityException('Apenas eventos em rascunho podem ser removidos'),
      );

      await expect(controller.remove(eventId, buildUser())).rejects.toThrow(UnprocessableEntityException);
    });
  });
  describe('duplicate', () => {
    it('delega origem e usuário completo e retorna o novo evento com dias', async () => {
      const user = buildUser();
      const duplicated = buildEventWithDays({ id: 'evento-novo' });
      serviceMock.duplicate.mockResolvedValue(duplicated);

      expect(await controller.duplicate(eventId, user)).toEqual(duplicated);
      expect(serviceMock.duplicate).toHaveBeenCalledWith(eventId, user);
    });

    it('declara o POST com status 201 restrito aos papéis do circuito', () => {
      const handler = EventsController.prototype.duplicate;

      expect(Reflect.getMetadata('path', handler)).toBe('events/:id/duplicates');
      expect(Reflect.getMetadata('method', handler)).toBe(RequestMethod.POST);
      expect(Reflect.getMetadata('__httpCode__', handler)).toBe(HttpStatus.CREATED);
      expect(Reflect.getMetadata('roles', handler)).toEqual(['CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT']);
    });

    it('propaga o 404 sem revelar se a origem pertence a outro circuito', async () => {
      serviceMock.duplicate.mockRejectedValue(new NotFoundException('Evento não encontrado'));

      await expect(controller.duplicate(eventId, buildUser())).rejects.toThrow('Evento não encontrado');
    });
  });
});
