import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { type AccessPolicy, resolveAccessPolicy } from '../auth/access-policy.util';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { CongregationTeamController } from './congregation-team.controller';
import { CongregationTeamService } from './congregation-team.service';
import type { PromoteAssistantDto } from './dto/promote-assistant.dto';

const CONGREGATION_ID = 'congregation-1';
const USER: JwtPayload = {
  sub: 'user-1',
  email: 'coord@suoac.test',
  role: 'CONGREGATION_COORDINATOR',
  circuitId: 'circuit-1',
  congregationId: CONGREGATION_ID,
};

describe('CongregationTeamController', () => {
  const service = {
    getTeam: jest.fn(),
    getMembers: jest.fn(),
    promoteAssistant: jest.fn(),
    resendAssistantInvitation: jest.fn(),
    revokeAssistantInvitation: jest.fn(),
    removeAssistant: jest.fn(),
  };
  let controller: CongregationTeamController;

  beforeEach(async () => {
    jest.resetAllMocks();
    const moduleRef = await Test.createTestingModule({
      controllers: [CongregationTeamController],
      providers: [{ provide: CongregationTeamService, useValue: service }],
    }).compile();
    controller = moduleRef.get(CongregationTeamController);
  });

  describe('política de papel', () => {
    function policyOf(method: keyof CongregationTeamController): AccessPolicy {
      return resolveAccessPolicy(
        new Reflector(),
        CongregationTeamController.prototype[method],
        CongregationTeamController,
      );
    }

    it.each([
      'getTeam',
      'promoteAssistant',
      'resendAssistantInvitation',
      'revokeAssistantInvitation',
      'removeAssistant',
    ] as const)('deve restringir %s ao coordenador do arranjo de ônibus na congregação', (method) => {
      expect(policyOf(method)).toEqual({ kind: 'ROLES', roles: ['CONGREGATION_COORDINATOR'] });
    });

    it('deve abrir a lista de membros também ao assistente', () => {
      expect(policyOf('getMembers')).toEqual({
        kind: 'ROLES',
        roles: ['CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT'],
      });
    });
  });

  it('deve propagar a recusa do service', async () => {
    service.getTeam.mockRejectedValue(new ForbiddenException());

    await expect(controller.getTeam(CONGREGATION_ID, USER)).rejects.toThrow(ForbiddenException);
  });

  it.each([
    'getTeam',
    'getMembers',
    'resendAssistantInvitation',
    'revokeAssistantInvitation',
    'removeAssistant',
  ] as const)('deve repassar %s ao service com o usuário completo', async (method) => {
    const response = { id: 'resposta-do-service' };
    service[method].mockResolvedValue(response);

    await expect(controller[method](CONGREGATION_ID, USER)).resolves.toBe(response);
    expect(service[method]).toHaveBeenCalledWith(CONGREGATION_ID, USER);
  });

  it('deve promover o assistente com os dados do convite', async () => {
    const dto: PromoteAssistantDto = { name: 'Paulo Lima', email: 'paulo@suoac.test' };
    const invitation = { id: 'invitation-1' };
    service.promoteAssistant.mockResolvedValue(invitation);

    await expect(controller.promoteAssistant(CONGREGATION_ID, USER, dto)).resolves.toBe(invitation);
    expect(service.promoteAssistant).toHaveBeenCalledWith(CONGREGATION_ID, USER, dto);
  });
});
