import { ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import type { FastifyRequest } from 'fastify';
import { mockDeep, type DeepMockProxy } from 'jest-mock-extended';
import request from 'supertest';
import { AuditRecorder } from '../src/audit-log/audit-recorder.service';
import { CircuitOwnershipGuard } from '../src/auth/guards/circuit-ownership.guard';
import { RolesGuard } from '../src/auth/guards/roles.guard';
import type { JwtPayload } from '../src/auth/interfaces/jwt-payload.interface';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { validationExceptionFactory } from '../src/common/validation/validation-exception.factory';
import { EventDaysController } from '../src/event-days/event-days.controller';
import { EventDaysService } from '../src/event-days/event-days.service';
import { EventsController } from '../src/events/events.controller';
import { EventsService } from '../src/events/events.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';

const CIRCUIT_ID = '6f1c2a4e-8b3d-4c5e-9f60-1a2b3c4d5e6f';
const OTHER_CIRCUIT_ID = '9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b';
const EVENT_ID = 'a1b2c3d4-0000-4000-8000-000000000001';
const DAY_ID = 'd1d2d3d4-0000-4000-8000-000000000001';

function buildUser(overrides: Partial<JwtPayload> = {}): JwtPayload {
  return {
    sub: '1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d',
    email: 'coordenador@example.com',
    role: 'CIRCUIT_COORDINATOR',
    circuitId: CIRCUIT_ID,
    congregationId: null,
    ...overrides,
  };
}

const CONGREGATION_USER = buildUser({ role: 'CONGREGATION_COORDINATOR', congregationId: 'cong-1' });

function buildCreateBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: 'Congresso Regional 2026',
    type: 'REGIONAL_CONVENTION',
    ticketPrice: 40,
    registrationDeadline: '2026-10-12',
    paymentDeadline: '2026-10-19',
    venue: 'Salão de Assembleias',
    days: [
      { date: '2026-10-24', departureTime: '07:00', returnTime: '17:00' },
      { date: '2026-10-23', departureTime: '06:30', returnTime: '18:30' },
    ],
    ...overrides,
  };
}

function buildDay(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: DAY_ID,
    dayNumber: 1,
    date: new Date('2026-10-23T00:00:00Z'),
    label: 'Dia 1 - Sexta-feira',
    departureTime: '06:30',
    returnTime: '18:30',
    status: 'ACTIVE',
    eventId: EVENT_ID,
    ...overrides,
  };
}

function buildEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: EVENT_ID,
    title: 'Congresso Regional 2026',
    type: 'REGIONAL_CONVENTION',
    ticketPrice: 40,
    status: 'DRAFT',
    registrationDeadline: new Date('2026-10-13T02:59:59.999Z'),
    paymentDeadline: new Date('2026-10-20T02:59:59.999Z'),
    publishedAt: null,
    registrationClosedAt: null,
    cancelledAt: null,
    cancelledBy: null,
    venue: 'Salão de Assembleias',
    address: null,
    city: null,
    state: null,
    observations: null,
    circuitId: CIRCUIT_ID,
    createdById: '1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('Dias do evento: contrato HTTP e respostas de erro (e2e)', () => {
  let app: NestFastifyApplication;
  let prismaMock: DeepMockProxy<PrismaClient>;
  let currentUser: JwtPayload;

  beforeEach(async () => {
    currentUser = buildUser();
    prismaMock = mockDeep<PrismaClient>();
    prismaMock.$transaction.mockImplementation((callback: unknown) =>
      (callback as (tx: unknown) => Promise<unknown>)(prismaMock),
    );

    const moduleFixture = await Test.createTestingModule({
      controllers: [EventsController, EventDaysController],
      providers: [
        EventsService,
        EventDaysService,
        { provide: PrismaService, useValue: { client: prismaMock } },
        { provide: AuditRecorder, useValue: { record: jest.fn().mockResolvedValue(undefined) } },
        // Mesma ordem do AppModule: papel antes do isolamento por circuito.
        { provide: APP_GUARD, useClass: RolesGuard },
        { provide: APP_GUARD, useClass: CircuitOwnershipGuard },
      ],
    }).compile();

    app = moduleFixture.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    // Faz o papel do JwtAuthGuard: coloca o usuário do token na requisição.
    app
      .getHttpAdapter()
      .getInstance()
      .addHook('onRequest', (req: FastifyRequest & { user?: JwtPayload }, _reply, done) => {
        req.user = currentUser;
        done();
      });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        exceptionFactory: validationExceptionFactory,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('POST /circuits/:circuitId/events com days', () => {
    const url = `/circuits/${CIRCUIT_ID}/events`;

    beforeEach(() => {
      prismaMock.circuit.findUnique.mockResolvedValue({ id: CIRCUIT_ID } as never);
      prismaMock.event.create.mockResolvedValue({
        ...buildEvent(),
        eventDays: [buildDay()],
      } as never);
    });

    it('responde 201 e grava os dias ordenados por data, sem address, city e state', async () => {
      const response = await request(app.getHttpServer()).post(url).send(buildCreateBody()).expect(201);

      expect(response.body).toMatchObject({ address: null, city: null, state: null });
      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            address: null,
            eventDays: {
              create: [
                expect.objectContaining({ dayNumber: 1, date: new Date('2026-10-23T00:00:00Z') }),
                expect.objectContaining({ dayNumber: 2, date: new Date('2026-10-24T00:00:00Z') }),
              ],
            },
          }),
        }),
      );
    });

    it('segue aceitando o formato legado (date, endDate e horários)', async () => {
      const { days: _days, ...legacy } = buildCreateBody();

      await request(app.getHttpServer())
        .post(url)
        .send({ ...legacy, date: '2026-10-23', endDate: '2026-10-24', departureTime: '06:30', returnTime: '18:30' })
        .expect(201);
    });

    it('responde 201 e usa days quando o corpo também traz campos legados malformados', async () => {
      await request(app.getHttpServer())
        .post(url)
        .send(buildCreateBody({ date: '23/10/2026', endDate: 'lixo', departureTime: 'cedo', returnTime: '' }))
        .expect(201);

      expect(prismaMock.event.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eventDays: {
              create: [expect.objectContaining({ date: new Date('2026-10-23T00:00:00Z') }), expect.anything()],
            },
          }),
        }),
      );
    });

    it('responde 400 com days vazio', async () => {
      const response = await request(app.getHttpServer())
        .post(url)
        .send(buildCreateBody({ days: [] }))
        .expect(400);

      expect(response.body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
    });

    it('responde 400 com mais de 14 dias', async () => {
      const days = Array.from({ length: 15 }, () => ({
        date: '2026-10-23',
        departureTime: '06:30',
        returnTime: '18:30',
      }));

      await request(app.getHttpServer()).post(url).send(buildCreateBody({ days })).expect(400);
    });

    it('responde 400 com data de dia fora do formato', async () => {
      const days = [{ date: '23/10/2026', departureTime: '06:30', returnTime: '18:30' }];

      const response = await request(app.getHttpServer()).post(url).send(buildCreateBody({ days })).expect(400);

      expect(JSON.stringify((response.body as { message: unknown }).message)).toContain('date');
    });

    it('responde 400 sem days nem date', async () => {
      const { days: _days, ...withoutDays } = buildCreateBody();

      await request(app.getHttpServer()).post(url).send(withoutDays).expect(400);
    });

    it('responde 403 para papel de congregação, sem consultar o banco', async () => {
      currentUser = CONGREGATION_USER;

      await request(app.getHttpServer()).post(url).send(buildCreateBody()).expect(403);

      expect(prismaMock.event.create).not.toHaveBeenCalled();
    });

    it('responde 403 quando o circuito da rota é de outro usuário', async () => {
      await request(app.getHttpServer())
        .post(`/circuits/${OTHER_CIRCUIT_ID}/events`)
        .send(buildCreateBody())
        .expect(403);

      expect(prismaMock.event.create).not.toHaveBeenCalled();
    });

    it('responde 404 quando o circuito não existe', async () => {
      prismaMock.circuit.findUnique.mockResolvedValue(null);

      await request(app.getHttpServer()).post(url).send(buildCreateBody()).expect(404);
    });

    it('responde 422 quando a assembleia tem mais de 1 dia', async () => {
      const response = await request(app.getHttpServer())
        .post(url)
        .send(buildCreateBody({ type: 'ASSEMBLY' }))
        .expect(422);

      expect(response.body).toMatchObject({ statusCode: 422, error: 'Unprocessable Entity', field: 'days' });
      expect(prismaMock.event.create).not.toHaveBeenCalled();
    });

    it('responde 422 quando duas datas se repetem', async () => {
      const days = [
        { date: '2026-10-23', departureTime: '06:30', returnTime: '18:30' },
        { date: '2026-10-23', departureTime: '07:00', returnTime: '17:00' },
      ];

      const response = await request(app.getHttpServer()).post(url).send(buildCreateBody({ days })).expect(422);

      expect(response.body).toMatchObject({ statusCode: 422, field: 'days' });
    });
  });

  describe('POST /events/:eventId/days', () => {
    const url = `/events/${EVENT_ID}/days`;
    const body = { date: '2026-10-24', departureTime: '07:00', returnTime: '17:00' };
    const created = buildDay({ id: 'novo', dayNumber: 2, date: new Date('2026-10-24T00:00:00Z') });

    function givenEvent(overrides: Record<string, unknown> = {}, existingDays: unknown[] = []): void {
      prismaMock.event.findUnique.mockResolvedValue(buildEvent(overrides) as never);
      prismaMock.eventDay.findMany
        .mockResolvedValueOnce(existingDays as never)
        .mockResolvedValueOnce([buildDay(), created] as never);
      prismaMock.eventDay.create.mockResolvedValue(created as never);
      prismaMock.eventDay.findUniqueOrThrow.mockResolvedValue(created as never);
    }

    const existingDay = { date: new Date('2026-10-23T00:00:00Z'), status: 'ACTIVE' };

    it('responde 201 com o dia criado, em evento DRAFT', async () => {
      givenEvent({}, [existingDay]);

      const response = await request(app.getHttpServer()).post(url).send(body).expect(201);

      expect(response.body).toMatchObject({ id: 'novo', dayNumber: 2, eventId: EVENT_ID });
    });

    it('responde 201 em evento OPEN', async () => {
      givenEvent({ status: 'OPEN' }, [existingDay]);

      await request(app.getHttpServer()).post(url).send(body).expect(201);
    });

    it('responde 201 para o Assistente do circuito', async () => {
      currentUser = buildUser({ role: 'CIRCUIT_ASSISTANT' });
      givenEvent({}, [existingDay]);

      await request(app.getHttpServer()).post(url).send(body).expect(201);
    });

    it('responde 400 com corpo inválido', async () => {
      const response = await request(app.getHttpServer())
        .post(url)
        .send({ date: '2026-10-24', departureTime: 'cedo', returnTime: '17:00' })
        .expect(400);

      expect(response.body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
    });

    it('responde 400 com campo desconhecido', async () => {
      await request(app.getHttpServer())
        .post(url)
        .send({ ...body, dayNumber: 9 })
        .expect(400);
    });

    it('responde 400 com eventId que não é UUID', async () => {
      await request(app.getHttpServer()).post('/events/nao-e-uuid/days').send(body).expect(400);
    });

    it('responde 403 para papel de congregação', async () => {
      currentUser = CONGREGATION_USER;

      await request(app.getHttpServer()).post(url).send(body).expect(403);

      expect(prismaMock.eventDay.create).not.toHaveBeenCalled();
    });

    it('responde 403 quando o evento é de outro circuito', async () => {
      givenEvent({ circuitId: OTHER_CIRCUIT_ID });

      await request(app.getHttpServer()).post(url).send(body).expect(403);

      expect(prismaMock.eventDay.create).not.toHaveBeenCalled();
    });

    it('responde 404 quando o evento não existe', async () => {
      prismaMock.event.findUnique.mockResolvedValue(null);

      await request(app.getHttpServer()).post(url).send(body).expect(404);
    });

    it('responde 409 apontando o campo date quando já existe dia na data', async () => {
      givenEvent({}, [{ date: new Date('2026-10-24T00:00:00Z'), status: 'ACTIVE' }]);

      const response = await request(app.getHttpServer()).post(url).send(body).expect(409);

      expect(response.body).toMatchObject({ statusCode: 409, error: 'Conflict', field: 'date' });
      expect(prismaMock.eventDay.create).not.toHaveBeenCalled();
    });

    it.each(['CLOSED', 'FINISHED', 'CANCELLED'])('responde 422 quando o evento está em %s', async (status) => {
      givenEvent({ status });

      const response = await request(app.getHttpServer()).post(url).send(body).expect(422);

      expect(response.body).toMatchObject({
        statusCode: 422,
        error: 'Unprocessable Entity',
        code: 'EVENT_STATUS_INVALID',
      });
      expect(response.body).not.toHaveProperty('field');
    });

    it('responde 422 no 15º dia do evento, contando os cancelados', async () => {
      const fourteen = Array.from({ length: 14 }, (_, index) => ({
        date: new Date(Date.UTC(2026, 8, index + 1)),
        status: index === 0 ? 'CANCELLED' : 'ACTIVE',
      }));
      givenEvent({}, fourteen);

      const response = await request(app.getHttpServer()).post(url).send(body).expect(422);

      expect(response.body).toMatchObject({ statusCode: 422, error: 'Unprocessable Entity', field: 'days' });
      expect((response.body as { message: string }).message).toContain('no máximo 14 dias');
      expect(prismaMock.eventDay.create).not.toHaveBeenCalled();
    });

    it('responde 422 quando a assembleia já tem 1 dia ativo', async () => {
      givenEvent({ type: 'ASSEMBLY' }, [existingDay]);

      const response = await request(app.getHttpServer()).post(url).send(body).expect(422);

      expect(response.body).toMatchObject({ statusCode: 422, field: 'days' });
      expect(prismaMock.eventDay.create).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /event-days/:id', () => {
    const url = `/event-days/${DAY_ID}`;

    function givenDay(eventOverrides: Record<string, unknown> = {}, daysCount = 2): void {
      prismaMock.eventDay.findUnique.mockResolvedValue({ ...buildDay(), event: buildEvent(eventOverrides) } as never);
      prismaMock.event.findUnique.mockResolvedValue(buildEvent(eventOverrides) as never);
      prismaMock.eventDay.count.mockResolvedValue(daysCount);
      prismaMock.eventDay.findMany.mockResolvedValue([] as never);
    }

    it('responde 204 sem corpo e remove o dia em evento DRAFT', async () => {
      givenDay();

      const response = await request(app.getHttpServer()).delete(url).expect(204);

      expect(response.text).toBe('');
      expect(prismaMock.eventDay.delete).toHaveBeenCalledWith({ where: { id: DAY_ID } });
    });

    it('responde 204 para o Assistente do circuito', async () => {
      currentUser = buildUser({ role: 'CIRCUIT_ASSISTANT' });
      givenDay();

      await request(app.getHttpServer()).delete(url).expect(204);
    });

    it('responde 400 com id que não é UUID', async () => {
      await request(app.getHttpServer()).delete('/event-days/nao-e-uuid').expect(400);
    });

    it('responde 403 para papel de congregação', async () => {
      currentUser = CONGREGATION_USER;

      await request(app.getHttpServer()).delete(url).expect(403);

      expect(prismaMock.eventDay.delete).not.toHaveBeenCalled();
    });

    it('responde 403 quando o dia é de evento de outro circuito', async () => {
      givenDay({ circuitId: OTHER_CIRCUIT_ID });

      await request(app.getHttpServer()).delete(url).expect(403);

      expect(prismaMock.eventDay.delete).not.toHaveBeenCalled();
    });

    it('responde 404 quando o dia não existe', async () => {
      prismaMock.eventDay.findUnique.mockResolvedValue(null);

      await request(app.getHttpServer()).delete(url).expect(404);
    });

    it.each(['OPEN', 'CLOSED', 'CANCELLED'])('responde 422 quando o evento está em %s', async (status) => {
      givenDay({ status });

      const response = await request(app.getHttpServer()).delete(url).expect(422);

      expect(response.body).toMatchObject({
        statusCode: 422,
        error: 'Unprocessable Entity',
        code: 'EVENT_STATUS_INVALID',
      });
      expect(response.body).not.toHaveProperty('field');
      expect(prismaMock.eventDay.delete).not.toHaveBeenCalled();
    });

    it('responde 422 ao remover o último dia do evento', async () => {
      givenDay({}, 1);

      const response = await request(app.getHttpServer()).delete(url).expect(422);

      expect(response.body).toMatchObject({ statusCode: 422, field: 'days' });
      expect((response.body as { message: string }).message).toContain('último dia');
      expect(prismaMock.eventDay.delete).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /events/:id com o local opcional', () => {
    const url = `/events/${EVENT_ID}`;

    it('responde 200 ao limpar address, city e state, e devolve null', async () => {
      prismaMock.event.findUnique.mockResolvedValue(
        buildEvent({ address: 'Rua A', city: 'Campinas', state: 'SP' }) as never,
      );
      prismaMock.event.update.mockResolvedValue(buildEvent() as never);

      const response = await request(app.getHttpServer())
        .patch(url)
        .send({ address: null, city: null, state: null })
        .expect(200);

      expect(response.body).toMatchObject({ address: null, city: null, state: null });
      expect(prismaMock.event.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { address: null, city: null, state: null } }),
      );
    });

    it('responde 400 quando o corpo traz type, que a edição não aceita', async () => {
      await request(app.getHttpServer()).patch(url).send({ type: 'OTHER' }).expect(400);
    });

    it('responde 403 quando o Assistente edita um prazo em evento OPEN', async () => {
      currentUser = buildUser({ role: 'CIRCUIT_ASSISTANT' });
      prismaMock.event.findUnique.mockResolvedValue(buildEvent({ status: 'OPEN' }) as never);

      const response = await request(app.getHttpServer())
        .patch(url)
        .send({ paymentDeadline: '2026-10-25', registrationDeadline: '2026-10-20' })
        .expect(403);

      expect(response.body).toMatchObject({
        statusCode: 403,
        error: 'Forbidden',
        field: 'registrationDeadline',
        code: 'EVENT_FIELD_ROLE_RESTRICTED',
        fields: [
          { field: 'registrationDeadline', message: expect.any(String) },
          { field: 'paymentDeadline', message: expect.any(String) },
        ],
      });
      expect((response.body as { message: string }).message).toContain('Coordenador do arranjo de ônibus no circuito');
      expect((response.body as { message: string }).message).not.toContain('CIRCUIT_COORDINATOR');
    });

    it('responde 422 ao editar campo bloqueado pelo status', async () => {
      prismaMock.event.findUnique.mockResolvedValue(buildEvent({ status: 'CLOSED' }) as never);

      const response = await request(app.getHttpServer())
        .patch(url)
        .send({ title: 'Outro nome', venue: 'Outro salão' })
        .expect(422);

      expect(response.body).toMatchObject({
        statusCode: 422,
        error: 'Unprocessable Entity',
        field: 'title',
        code: 'EVENT_FIELD_NOT_EDITABLE',
        fields: [
          { field: 'title', message: expect.any(String) },
          { field: 'venue', message: expect.any(String) },
        ],
      });
    });
  });
});
