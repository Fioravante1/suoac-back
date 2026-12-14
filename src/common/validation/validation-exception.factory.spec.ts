import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { plainToInstance, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsString,
  Length,
  Matches,
  ValidateNested,
  validate,
  type ValidationError,
} from 'class-validator';
import { CreateCircuitSignupDto } from '../../auth/dto/create-circuit-signup.dto';
import { PASSWORD_COMPLEXITY_MESSAGE } from '../validators/password.constants';
import { flattenValidationErrors, validationExceptionFactory } from './validation-exception.factory';

// ── Helpers ──────────────────────────────────────────────────────
class FlatDto {
  @IsString({ message: 'O nome deve ser um texto' })
  @Length(2, 100, { message: 'O nome deve ter entre 2 e 100 caracteres' })
  name!: string;

  @Matches(/^[A-Z]{2}$/, { message: 'A UF deve ter exatamente 2 letras' })
  state!: string;
}

class DayDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'A data deve estar no formato AAAA-MM-DD' })
  date!: string;
}

class ScheduleDto {
  @ArrayMinSize(2, { message: 'Informe ao menos 2 dias' })
  @ValidateNested({ each: true })
  @Type(() => DayDto)
  days!: DayDto[];
}

class EventDto {
  @ValidateNested()
  @Type(() => ScheduleDto)
  schedule!: ScheduleDto;
}

/** Valida como o `ValidationPipe` global, com as mesmas opções de whitelist. */
async function validateLikePipe<T extends object>(
  cls: new () => T,
  raw: Record<string, unknown>,
): Promise<ValidationError[]> {
  return validate(plainToInstance(cls, raw), { whitelist: true, forbidNonWhitelisted: true });
}

function buildSignupRaw(coordinatorOverrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    coordinator: {
      name: 'João Silva',
      email: 'joao@example.com',
      phone: '11987654321',
      password: 'Senha-Segura123',
      ...coordinatorOverrides,
    },
    circuit: { name: 'SP-17', city: 'São Paulo', state: 'SP' },
    congregations: [{ code: 'SP17-CENTRAL', name: 'Central' }],
  };
}

// ── Test Suite ───────────────────────────────────────────────────
describe('flattenValidationErrors', () => {
  it('deve devolver uma entrada por restrição violada em DTO plano', async () => {
    const errors = await validateLikePipe(FlatDto, { name: 'A', state: 'sp' });

    expect(flattenValidationErrors(errors)).toEqual([
      { field: 'name', message: 'O nome deve ter entre 2 e 100 caracteres' },
      { field: 'state', message: 'A UF deve ter exatamente 2 letras' },
    ]);
  });

  it('deve trazer todas as restrições de um mesmo campo', async () => {
    const errors = await validateLikePipe(FlatDto, { name: 42, state: 'SP' });

    expect(flattenValidationErrors(errors)).toEqual([
      { field: 'name', message: 'O nome deve ter entre 2 e 100 caracteres' },
      { field: 'name', message: 'O nome deve ser um texto' },
    ]);
  });

  it('deve montar o caminho completo do campo em DTO aninhado, com a frase inteira', async () => {
    const errors = await validateLikePipe(CreateCircuitSignupDto, buildSignupRaw({ password: 'senhafraca123' }));

    expect(flattenValidationErrors(errors)).toEqual([
      { field: 'coordinator.password', message: PASSWORD_COMPLEXITY_MESSAGE },
    ]);
  });

  it('deve incluir o índice da lista no caminho de um item aninhado', async () => {
    const errors = await validateLikePipe(EventDto, {
      schedule: { days: [{ date: '2026-12-14' }, { date: '14/12/2026' }] },
    });

    expect(flattenValidationErrors(errors)).toEqual([
      { field: 'schedule.days.1.date', message: 'A data deve estar no formato AAAA-MM-DD' },
    ]);
  });

  it('deve manter a restrição do próprio nó pai, além das dos filhos', async () => {
    const errors = await validateLikePipe(EventDto, { schedule: { days: [{ date: '14/12/2026' }] } });

    expect(flattenValidationErrors(errors)).toEqual([
      { field: 'schedule.days', message: 'Informe ao menos 2 dias' },
      { field: 'schedule.days.0.date', message: 'A data deve estar no formato AAAA-MM-DD' },
    ]);
  });

  it('deve apontar a propriedade desconhecida recusada pelo forbidNonWhitelisted', async () => {
    const errors = await validateLikePipe(CreateCircuitSignupDto, buildSignupRaw({ role: 'ADMIN' }));

    expect(flattenValidationErrors(errors)).toEqual([
      { field: 'coordinator.role', message: 'property role should not exist' },
    ]);
  });
});

describe('validationExceptionFactory', () => {
  it('deve responder 400 com as frases em message e os caminhos em fields', async () => {
    const errors = await validateLikePipe(CreateCircuitSignupDto, {
      ...buildSignupRaw({ password: 'senhafraca123' }),
      circuit: { name: 'SP-17', city: 'São Paulo', state: 'S' },
    });

    const exception = validationExceptionFactory(errors);

    expect(exception).toBeInstanceOf(BadRequestException);
    expect(exception.getResponse()).toEqual({
      statusCode: 400,
      message: [PASSWORD_COMPLEXITY_MESSAGE, 'A UF deve ter exatamente 2 letras'],
      error: 'Bad Request',
      fields: [
        { field: 'coordinator.password', message: PASSWORD_COMPLEXITY_MESSAGE },
        { field: 'circuit.state', message: 'A UF deve ter exatamente 2 letras' },
      ],
    });
  });

  it('deve manter message como lista de frases em DTO plano', async () => {
    const errors = await validateLikePipe(FlatDto, { name: 'Central', state: 'sp' });

    expect(validationExceptionFactory(errors).getResponse()).toMatchObject({
      message: ['A UF deve ter exatamente 2 letras'],
    });
  });
});
