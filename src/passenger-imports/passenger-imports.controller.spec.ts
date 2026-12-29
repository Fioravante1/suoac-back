import { Test } from '@nestjs/testing';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import type { ConfirmPassengerImportDto } from './dto/confirm-passenger-import.dto';
import { PassengerImportsController } from './passenger-imports.controller';
import { PassengerImportsService } from './passenger-imports.service';

describe('PassengerImportsController', () => {
  const service = { preview: jest.fn(), confirm: jest.fn() };
  const user = { sub: 'user-1' } as JwtPayload;
  const dto: ConfirmPassengerImportDto = { rows: [{ line: 1, name: 'Ana', rg: '12345' }], dayIds: ['day-1'] };
  let controller: PassengerImportsController;

  beforeEach(async () => {
    jest.resetAllMocks();
    const moduleRef = await Test.createTestingModule({
      controllers: [PassengerImportsController],
      providers: [{ provide: PassengerImportsService, useValue: service }],
    }).compile();
    controller = moduleRef.get(PassengerImportsController);
  });

  it.each(['preview', 'confirm'] as const)('deve repassar %s ao service com o usuário completo', async (method) => {
    const response = { congregationId: 'c-1' };
    service[method].mockResolvedValue(response);

    await expect(controller[method]('event-1', dto, user)).resolves.toBe(response);
    expect(service[method]).toHaveBeenCalledWith('event-1', dto, user);
  });
});
