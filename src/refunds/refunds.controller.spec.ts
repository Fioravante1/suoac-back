import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { FastifyReply } from 'fastify';
import { resolveAccessPolicy } from '../auth/access-policy.util';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { XLSX_CONTENT_TYPE } from '../common/export/export.constants';
import type { CreateRefundDto } from './dto/create-refund.dto';
import type { RefundResponse } from './interfaces/refund-response.interface';
import { RefundsController } from './refunds.controller';
import { RefundsService } from './refunds.service';

const USER: JwtPayload = {
  sub: 'user-1',
  email: 'coord@suoac.test',
  role: 'CONGREGATION_COORDINATOR',
  circuitId: 'circuit-1',
  congregationId: 'congregation-1',
};

function buildRefund(overrides: Partial<RefundResponse> = {}): RefundResponse {
  return {
    id: 'refund-1',
    eventId: 'event-1',
    congregationId: 'congregation-1',
    congregationName: 'Jardim Paulista',
    amount: '40.00',
    refundedAt: new Date('2026-12-01T10:00:00Z'),
    observations: null,
    registeredById: USER.sub,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    ...overrides,
  };
}

function buildReply(): { header: jest.Mock; send: jest.Mock } {
  const reply = { header: jest.fn(), send: jest.fn() };
  reply.header.mockReturnValue(reply);
  reply.send.mockReturnValue(reply);
  return reply;
}

describe('RefundsController', () => {
  const service = {
    getSummary: jest.fn(),
    exportSummary: jest.fn(),
    findByEvent: jest.fn(),
    create: jest.fn(),
    remove: jest.fn(),
  };
  let controller: RefundsController;

  beforeEach(async () => {
    jest.resetAllMocks();
    const moduleRef = await Test.createTestingModule({
      controllers: [RefundsController],
      providers: [{ provide: RefundsService, useValue: service }],
    }).compile();
    controller = moduleRef.get(RefundsController);
  });

  it.each(['getSummary', 'exportSummary', 'findByEvent', 'create'] as const)(
    'deve abrir %s aos quatro papéis: o recorte por congregação é do service',
    (method) => {
      expect(resolveAccessPolicy(new Reflector(), RefundsController.prototype[method], RefundsController)).toEqual({
        kind: 'ANY_ROLE',
      });
    },
  );

  it('deve deixar o estorno só para o circuito', () => {
    expect(resolveAccessPolicy(new Reflector(), RefundsController.prototype.remove, RefundsController)).toEqual({
      kind: 'ROLES',
      roles: ['CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT'],
    });
  });

  it('deve propagar a recusa do service', async () => {
    service.getSummary.mockRejectedValue(new ForbiddenException());

    await expect(controller.getSummary('event-1', USER)).rejects.toThrow(ForbiddenException);
  });

  it('deve pedir o resumo com o usuário completo', async () => {
    const summary = { totals: {}, congregations: [] };
    service.getSummary.mockResolvedValue(summary);

    await expect(controller.getSummary('event-1', USER)).resolves.toBe(summary);
    expect(service.getSummary).toHaveBeenCalledWith('event-1', USER);
  });

  it('deve listar repassando o filtro e o usuário', async () => {
    const refunds = [buildRefund()];
    const query = { congregationId: 'congregation-1' };
    service.findByEvent.mockResolvedValue(refunds);

    await expect(controller.findByEvent('event-1', query, USER)).resolves.toBe(refunds);
    expect(service.findByEvent).toHaveBeenCalledWith('event-1', USER, query);
  });

  it('deve registrar repassando o corpo e o usuário', async () => {
    const refund = buildRefund();
    const dto: CreateRefundDto = { congregationId: 'congregation-1', amount: 40, refundedAt: '2026-12-01T10:00:00Z' };
    service.create.mockResolvedValue(refund);

    await expect(controller.create('event-1', USER, dto)).resolves.toBe(refund);
    expect(service.create).toHaveBeenCalledWith('event-1', USER, dto);
  });

  it('deve estornar repassando o usuário, sem corpo na resposta', async () => {
    service.remove.mockResolvedValue(undefined);

    await expect(controller.remove('refund-1', USER)).resolves.toBeUndefined();
    expect(service.remove).toHaveBeenCalledWith('refund-1', USER);
  });

  it('deve enviar o arquivo exportado com o tipo e o nome que o service definiu', async () => {
    const buffer = Buffer.from('planilha');
    const reply = buildReply();
    service.exportSummary.mockResolvedValue({
      buffer,
      filename: 'devolucoes-event-1.xlsx',
      contentType: XLSX_CONTENT_TYPE,
    });

    await controller.exportSummary('event-1', { format: 'xlsx' }, USER, reply as unknown as FastifyReply);

    expect(service.exportSummary).toHaveBeenCalledWith('event-1', USER, { format: 'xlsx' });
    expect(reply.header).toHaveBeenCalledWith('Content-Type', XLSX_CONTENT_TYPE);
    expect(reply.header).toHaveBeenCalledWith('Content-Disposition', 'attachment; filename="devolucoes-event-1.xlsx"');
    expect(reply.send).toHaveBeenCalledWith(buffer);
  });
});
