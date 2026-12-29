import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { SeatAllocationService } from '../buses/seat-allocation.service';
import {
  checkCircuitOwnership,
  checkCongregationPermission,
  getUserCongregationIds,
  isCircuitRole,
} from '../common/authorization/circuit-ownership.util';
import { EncryptionService } from '../common/encryption/encryption.service';
import { EVENT_ERROR_CODES, fieldErrorBody } from '../common/exceptions/field-error.util';
import { multiplyMoney } from '../common/money/money.util';
import { CongregationEventStatusService } from '../congregation-event-status/congregation-event-status.service';
import { lockEvent } from '../events/event-lock.util';
import { EVENT_PARTICIPATING_CONGREGATIONS, isCongregationParticipating } from '../events/event-participation.util';
import type { Prisma } from '../generated/prisma/client';
import { EventDayStatus, EventStatus, PaymentStatus } from '../generated/prisma/enums';
import { findLastEventsByPassengerIds } from '../passengers/passenger-last-event.util';
import { PrismaService } from '../prisma/prisma.service';
import type { ConfirmPassengerImportDto } from './dto/confirm-passenger-import.dto';
import type { PreviewPassengerImportDto } from './dto/preview-passenger-import.dto';
import type {
  PassengerImportDayResult,
  PassengerImportPreviewResponse,
  PassengerImportPreviewRow,
  PassengerImportResponse,
  PassengerImportRowStatus,
} from './interfaces/passenger-import-response.interface';
import {
  PASSENGER_IMPORT_INVALID_ROWS_CODE,
  PASSENGER_IMPORT_TRANSACTION_TIMEOUT_MS,
} from './passenger-import.constants';
import { type CheckedRow, checkRows, isProblemRow, isValidRow, type ValidRow } from './passenger-import-rows.util';

const IMPORT_EVENT_INCLUDE = {
  eventDays: { orderBy: { dayNumber: 'asc' } },
  ...EVENT_PARTICIPATING_CONGREGATIONS,
} satisfies Prisma.EventInclude;

type ImportEvent = Prisma.EventGetPayload<{ include: typeof IMPORT_EVENT_INCLUDE }>;

interface RegisteredPassenger {
  id: string;
  name: string;
  rgHash: string;
}

/** O que o banco já sabe sobre os RGs da lista, indexado pelo hash. */
interface KnownPassengers {
  enrolledCongregations: Map<string, { id: string; name: string }>;
  registered: Map<string, RegisteredPassenger>;
}

interface ImportTarget {
  eventId: string;
  congregationId: string;
  dayIds: string[];
}

@Injectable()
export class PassengerImportsService {
  private readonly logger = new Logger(PassengerImportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly congregationEventStatusService: CongregationEventStatusService,
    private readonly auditLogService: AuditLogService,
    private readonly seatAllocationService: SeatAllocationService,
  ) {}

  /** Classifica cada linha sem gravar nada. */
  async preview(
    eventId: string,
    dto: PreviewPassengerImportDto,
    user: JwtPayload,
  ): Promise<PassengerImportPreviewResponse> {
    const { congregationId } = await this.resolveImportContext(eventId, dto.congregationId, user);
    const checkedRows = this.checkRows(dto);
    const known = await this.findKnownPassengers(this.prisma.client, eventId, congregationId, checkedRows);
    const existingIds = checkedRows
      .filter((row) => this.classify(row, known) === 'EXISTING')
      .flatMap((row) => this.findRegistered(row, known)?.id ?? []);
    const lastEvents = await findLastEventsByPassengerIds(this.prisma.client, existingIds, eventId);
    const rows = checkedRows.map((row): PassengerImportPreviewRow => {
      const status = this.classify(row, known);
      const passenger = status === 'EXISTING' ? this.findRegistered(row, known) : undefined;

      return {
        line: row.line,
        status,
        name: passenger?.name ?? row.name,
        passengerId: passenger?.id ?? null,
        lastEvent: (passenger && lastEvents.get(passenger.id)) ?? null,
        enrolledCongregation: this.findVisibleEnrolledCongregation(row, known, user),
      };
    });

    this.logger.debug(
      `Lista de passageiros conferida — eventId=${eventId}, congregationId=${congregationId}, rows=${rows.length}`,
    );

    return { congregationId, totalRows: rows.length, countByStatus: this.countByStatus(rows), rows };
  }

  /** Inscreve a lista inteira numa transação só: qualquer falha não deixa ninguém inscrito. */
  async confirm(eventId: string, dto: ConfirmPassengerImportDto, user: JwtPayload): Promise<PassengerImportResponse> {
    const { event, congregationId } = await this.resolveImportContext(eventId, dto.congregationId, user);
    this.ensureActiveDays(event, dto.dayIds);

    // Os problemas da planilha não dependem do banco: recusar aqui evita travar o evento à toa.
    const checkedRows = this.checkRows(dto);
    this.ensureNoProblemRows(checkedRows);

    const target: ImportTarget = { eventId, congregationId, dayIds: dto.dayIds };
    const result = await this.prisma.client.$transaction(
      (tx) => this.enrollRows(tx, target, checkedRows.filter(isValidRow), user),
      { timeout: PASSENGER_IMPORT_TRANSACTION_TIMEOUT_MS },
    );

    this.logger.log(
      `Lista de passageiros importada — eventId=${eventId}, congregationId=${congregationId}, enrolled=${result.enrolledCount}, created=${result.createdPassengerCount}, alreadyEnrolled=${result.alreadyEnrolledCount}`,
    );

    return result;
  }

  /**
   * Grava as inscrições com o evento travado. O `FOR UPDATE` faz uma importação esperar qualquer
   * outra inscrição do evento, e tudo que foi lido antes dele é relido aqui: evento, dias, lista
   * finalizada e quem já está inscrito. A ordem das travas é a de sempre: evento e depois dias.
   */
  private async enrollRows(
    tx: Prisma.TransactionClient,
    target: ImportTarget,
    rows: ValidRow[],
    user: JwtPayload,
  ): Promise<PassengerImportResponse> {
    const { eventId, congregationId, dayIds } = target;
    await lockEvent(tx, eventId);

    const event = await tx.event.findUnique({ where: { id: eventId }, include: IMPORT_EVENT_INCLUDE });

    if (!event) {
      throw new NotFoundException('Evento não encontrado');
    }

    this.ensureEventAcceptsImport(event, congregationId, user);
    this.ensureActiveDays(event, dayIds);
    await this.congregationEventStatusService.ensureNotFinalized(eventId, congregationId, user, 'inscrições', tx);
    await this.seatAllocationService.lockDays(tx, dayIds);

    const known = await this.findKnownPassengers(tx, eventId, congregationId, rows);
    const newRows = rows.filter((row) => this.classify(row, known) === 'NEW');
    const rowsToEnroll = rows.filter((row) => this.classify(row, known) !== 'ALREADY_ENROLLED');
    const createdPassengers = await this.createPassengers(tx, congregationId, newRows, user);
    const passengers = await this.mapPassengerIds(tx, congregationId, newRows, createdPassengers, known);
    const enrollmentIds = await this.createEnrollments(
      tx,
      event,
      target,
      rowsToEnroll.map((row) => this.requirePassengerId(row, passengers)),
      user,
    );

    return {
      congregationId,
      enrolledCount: enrollmentIds.length,
      createdPassengerCount: createdPassengers.length,
      alreadyEnrolledCount: rows.length - rowsToEnroll.length,
      days: await this.countWithoutSeat(tx, event, dayIds, enrollmentIds),
    };
  }

  /**
   * Cadastra os passageiros novos. O cadastro avulso não trava o evento, então outro pedido pode ter
   * gravado o mesmo RG depois da leitura: `skipDuplicates` aproveita esse cadastro em vez de falhar.
   *
   * Importações de eventos diferentes não disputam a trava do evento, mas disputam a chave única do
   * cadastro. Gravar sempre em ordem de `rgHash` faz uma esperar a outra em vez de entrar em deadlock.
   */
  private async createPassengers(
    tx: Prisma.TransactionClient,
    congregationId: string,
    rows: ValidRow[],
    user: JwtPayload,
  ): Promise<{ id: string; rgHash: string }[]> {
    if (rows.length === 0) {
      return [];
    }

    const orderedRows = [...rows].sort((a, b) => (a.rgHash < b.rgHash ? -1 : 1));
    const created = await tx.passenger.createManyAndReturn({
      data: orderedRows.map(({ name, normalizedRg, rgHash }) => ({
        name,
        rgEncrypted: this.encryption.encrypt(normalizedRg),
        rgHash,
        congregationId,
      })),
      skipDuplicates: true,
      select: { id: true, rgHash: true },
    });

    await tx.auditLog.createMany({
      data: created.map(({ id }) =>
        this.auditLogService.buildCreateData('CREATE', 'Passenger', id, user.sub, {
          oldValues: null,
          newValues: { congregationId, source: 'PASSENGER_IMPORT' },
        }),
      ),
    });

    return created;
  }

  /** Id do cadastro de cada RG, relendo os que outro pedido gravou no meio da importação. */
  private async mapPassengerIds(
    tx: Prisma.TransactionClient,
    congregationId: string,
    newRows: ValidRow[],
    created: { id: string; rgHash: string }[],
    known: KnownPassengers,
  ): Promise<Map<string, string>> {
    const createdHashes = new Set(created.map(({ rgHash }) => rgHash));
    const skippedHashes = newRows.map(({ rgHash }) => rgHash).filter((rgHash) => !createdHashes.has(rgHash));
    const skipped =
      skippedHashes.length > 0
        ? await tx.passenger.findMany({
            where: { congregationId, rgHash: { in: skippedHashes } },
            select: { id: true, rgHash: true },
          })
        : [];

    return new Map([...known.registered.values(), ...created, ...skipped].map(({ id, rgHash }) => [rgHash, id]));
  }

  /**
   * O cadastro que outro pedido gravou pode ter sido apagado antes da releitura. Deixar a linha de fora
   * confirmaria a lista pela metade: o erro desfaz a transação inteira, e reenviar a lista resolve.
   */
  private requirePassengerId(row: ValidRow, passengers: Map<string, string>): string {
    const passengerId = passengers.get(row.rgHash);

    if (!passengerId) {
      this.logger.warn(`Importação desfeita: cadastro removido no meio da gravação — line=${row.line}`);
      throw new ConflictException('Um cadastro da lista mudou durante a importação. Envie a lista de novo');
    }

    return passengerId;
  }

  private async createEnrollments(
    tx: Prisma.TransactionClient,
    event: ImportEvent,
    target: ImportTarget,
    passengerIds: string[],
    user: JwtPayload,
  ): Promise<string[]> {
    if (passengerIds.length === 0) {
      return [];
    }

    const { eventId, congregationId, dayIds } = target;
    const totalAmount = multiplyMoney(event.ticketPrice, dayIds.length);
    // A fila de poltronas desempata pelo id quando a inscrição é do mesmo instante: ids em ordem
    // crescente fazem as poltronas seguirem a ordem da planilha.
    const orderedIds = passengerIds.map(() => randomUUID()).sort();
    const createdAt = new Date();
    const enrollments = await tx.eventPassenger.createManyAndReturn({
      data: passengerIds.map((passengerId, index) => ({
        id: orderedIds[index],
        eventId,
        passengerId,
        congregationId,
        totalAmount,
        paidAmount: 0,
        paymentStatus: PaymentStatus.PENDING,
        registeredById: user.sub,
        createdAt,
      })),
      select: { id: true, passengerId: true },
    });

    await tx.eventPassengerDay.createMany({
      data: enrollments.flatMap(({ id }) => dayIds.map((eventDayId) => ({ eventPassengerId: id, eventDayId }))),
    });
    await tx.auditLog.createMany({
      data: enrollments.map(({ id, passengerId }) =>
        this.auditLogService.buildCreateData('CREATE', 'EventPassenger', id, user.sub, {
          oldValues: null,
          newValues: {
            eventId,
            congregationId,
            passengerId,
            dayIds,
            totalAmount,
            paymentStatus: PaymentStatus.PENDING,
            source: 'PASSENGER_IMPORT',
          },
        }),
      ),
    });
    await this.seatAllocationService.fillFreeSeats(tx, dayIds, 'REGISTRATION', user.sub);

    return enrollments.map(({ id }) => id);
  }

  /** Falta de vaga não é erro: a resposta diz quantos dos recém-inscritos ficaram sem poltrona em cada dia. */
  private async countWithoutSeat(
    tx: Prisma.TransactionClient,
    event: ImportEvent,
    dayIds: string[],
    enrollmentIds: string[],
  ): Promise<PassengerImportDayResult[]> {
    const waiting =
      enrollmentIds.length > 0
        ? await tx.eventPassengerDay.findMany({
            where: { eventPassengerId: { in: enrollmentIds }, busId: null },
            select: { eventDayId: true },
          })
        : [];

    return event.eventDays
      .filter(({ id }) => dayIds.includes(id))
      .map(({ id }) => ({
        eventDayId: id,
        withoutSeatCount: waiting.filter(({ eventDayId }) => eventDayId === id).length,
      }));
  }

  /** Validações comuns à conferência e à confirmação: as mesmas da inscrição individual. */
  private async resolveImportContext(
    eventId: string,
    requestedCongregationId: string | undefined,
    user: JwtPayload,
  ): Promise<{ event: ImportEvent; congregationId: string }> {
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      include: IMPORT_EVENT_INCLUDE,
    });

    if (!event) {
      this.logger.warn(`Evento não encontrado para importação — id=${eventId}`);
      throw new NotFoundException('Evento não encontrado');
    }

    checkCircuitOwnership(user, event.circuitId);

    const congregationId = requestedCongregationId
      ? await this.checkRequestedCongregation(requestedCongregationId, user)
      : await this.inferCongregation(event, user);

    this.ensureEventAcceptsImport(event, congregationId, user);
    await this.congregationEventStatusService.ensureNotFinalized(eventId, congregationId, user, 'inscrições');

    return { event, congregationId };
  }

  private async checkRequestedCongregation(congregationId: string, user: JwtPayload): Promise<string> {
    checkCongregationPermission(user, congregationId, 'passageiros');

    const congregation = await this.prisma.client.congregation.findFirst({
      where: { id: congregationId, isActive: true },
      select: { circuitId: true },
    });

    if (!congregation) {
      this.logger.warn(`Congregação não encontrada para importação — congregationId=${congregationId}`);
      throw new NotFoundException('Congregação não encontrada');
    }

    checkCircuitOwnership(user, congregation.circuitId);

    return congregationId;
  }

  /** Sem congregação no pedido, só vale quando o usuário de congregação tem uma única participante. */
  private async inferCongregation(event: ImportEvent, user: JwtPayload): Promise<string> {
    if (isCircuitRole(user.role)) {
      throw this.congregationRequired();
    }

    const allowedIds = getUserCongregationIds(user);

    if (allowedIds.length === 0) {
      throw new ForbiddenException('Usuário de congregação sem congregação vinculada');
    }

    const activeCongregations = await this.prisma.client.congregation.findMany({
      where: { id: { in: allowedIds }, circuitId: event.circuitId, isActive: true },
      select: { id: true },
    });
    const [congregation, ...others] = activeCongregations.filter(({ id }) => isCongregationParticipating(event, id));

    if (!congregation) {
      throw this.congregationNotParticipating();
    }

    if (others.length > 0) {
      throw this.congregationRequired();
    }

    return congregation.id;
  }

  private ensureEventAcceptsImport(event: ImportEvent, congregationId: string, user: JwtPayload): void {
    if (event.status !== EventStatus.OPEN) {
      throw new UnprocessableEntityException(
        `Operação permitida apenas para eventos com status OPEN. Status atual: ${event.status}`,
      );
    }

    if (!isCongregationParticipating(event, congregationId)) {
      throw this.congregationNotParticipating();
    }

    if (new Date() > event.registrationDeadline && !isCircuitRole(user.role)) {
      throw new UnprocessableEntityException('O prazo de inscrição expirou');
    }
  }

  private ensureActiveDays(event: ImportEvent, dayIds: string[]): void {
    if (dayIds.length === 0) {
      throw new UnprocessableEntityException(
        fieldErrorBody(422, 'Escolha ao menos um dia do evento', { field: 'dayIds' }),
      );
    }

    const activeDayIds = new Set(
      event.eventDays.filter(({ status }) => status === EventDayStatus.ACTIVE).map(({ id }) => id),
    );
    const invalidDayId = dayIds.find((dayId) => !activeDayIds.has(dayId));

    if (invalidDayId) {
      throw new UnprocessableEntityException(
        fieldErrorBody(422, `Dia inválido ou cancelado: ${invalidDayId}`, { field: 'dayIds' }),
      );
    }
  }

  private ensureNoProblemRows(rows: CheckedRow[]): void {
    const invalidRows = rows.filter(isProblemRow).map(({ line, problem }) => ({ line, status: problem }));

    if (invalidRows.length === 0) {
      return;
    }

    this.logger.warn(`Importação recusada por linhas com problema — total=${invalidRows.length}`);
    throw new UnprocessableEntityException({
      ...fieldErrorBody(422, 'A lista tem linhas com problema. Corrija-as e envie de novo', {
        code: PASSENGER_IMPORT_INVALID_ROWS_CODE,
      }),
      invalidRows,
    });
  }

  private checkRows(dto: PreviewPassengerImportDto): CheckedRow[] {
    return checkRows(dto.rows, (normalizedRg) => this.encryption.hash(normalizedRg));
  }

  private async findKnownPassengers(
    db: Prisma.TransactionClient,
    eventId: string,
    congregationId: string,
    rows: CheckedRow[],
  ): Promise<KnownPassengers> {
    const rgHashes = rows.filter(isValidRow).map(({ rgHash }) => rgHash);
    const enrollments = await db.eventPassenger.findMany({
      where: { eventId, passenger: { rgHash: { in: rgHashes } } },
      select: { passenger: { select: { rgHash: true } }, congregation: { select: { id: true, name: true } } },
    });
    const registered = await db.passenger.findMany({
      where: { congregationId, rgHash: { in: rgHashes } },
      select: { id: true, name: true, rgHash: true },
    });

    return {
      enrolledCongregations: new Map(
        enrollments.map(({ passenger, congregation }) => [passenger.rgHash, congregation]),
      ),
      registered: new Map(registered.map((passenger) => [passenger.rgHash, passenger])),
    };
  }

  private classify(row: CheckedRow, known: KnownPassengers): PassengerImportRowStatus {
    if (isProblemRow(row)) {
      return row.problem;
    }

    if (known.enrolledCongregations.has(row.rgHash)) {
      return 'ALREADY_ENROLLED';
    }

    return known.registered.has(row.rgHash) ? 'EXISTING' : 'NEW';
  }

  private findRegistered(row: CheckedRow, known: KnownPassengers): RegisteredPassenger | undefined {
    return isValidRow(row) ? known.registered.get(row.rgHash) : undefined;
  }

  /** Só o circuito vê quem inscreveu; a congregação sabe apenas que a pessoa já está no evento. */
  private findVisibleEnrolledCongregation(
    row: CheckedRow,
    known: KnownPassengers,
    user: JwtPayload,
  ): { id: string; name: string } | null {
    if (!isValidRow(row) || !isCircuitRole(user.role)) {
      return null;
    }

    return known.enrolledCongregations.get(row.rgHash) ?? null;
  }

  private countByStatus(rows: PassengerImportPreviewRow[]): Record<PassengerImportRowStatus, number> {
    const count = (status: PassengerImportRowStatus): number => rows.filter((row) => row.status === status).length;

    return {
      INVALID_NAME: count('INVALID_NAME'),
      INVALID_RG: count('INVALID_RG'),
      DUPLICATED_IN_FILE: count('DUPLICATED_IN_FILE'),
      ALREADY_ENROLLED: count('ALREADY_ENROLLED'),
      EXISTING: count('EXISTING'),
      NEW: count('NEW'),
    };
  }

  private congregationRequired(): UnprocessableEntityException {
    return new UnprocessableEntityException(
      fieldErrorBody(422, 'Informe a congregação da lista', { field: 'congregationId' }),
    );
  }

  private congregationNotParticipating(): UnprocessableEntityException {
    return new UnprocessableEntityException(
      fieldErrorBody(422, 'Esta congregação não participa deste evento', {
        code: EVENT_ERROR_CODES.CONGREGATION_NOT_PARTICIPATING,
      }),
    );
  }
}
