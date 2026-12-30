import type { EncryptionService } from '../../src/common/encryption/encryption.service';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { EventStatus, EventType, ExpenseCategory, PaymentStatus, UserRole } from '../../src/generated/prisma/enums';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Aparece em todo nome do outro circuito, e em mais nenhum: achá-lo numa resposta é vazamento. */
export const FOREIGN_CIRCUIT_MARK = 'Circuito Alheio';
/** Aparece no nome de quem é da outra congregação do mesmo circuito. */
export const SIBLING_MARK = 'Congregação Vizinha';

export const NEW_PASSWORD = 'SenhaNova@456';

export function futureDate(days: number): string {
  return new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
}

/** Ids fixos, para a tabela de rotas citá-los sem depender do banco. */
const ID_NUMBERS = {
  circuit: 1,
  ownCongregation: 2,
  siblingCongregation: 3,
  siblingAccount: 15,
  openEvent: 21,
  /** Evento de que só a outra congregação participa. */
  siblingEvent: 22,
  draftEvent: 23,
  cancelledEvent: 24,
  openDay: 31,
  openSecondDay: 32,
  siblingDay: 33,
  draftDay: 34,
  draftSecondDay: 35,
  bus: 41,
  ownEnrolledPassenger: 51,
  siblingEnrolledPassenger: 52,
  ownFreePassenger: 53,
  siblingFreePassenger: 54,
  ownEnrollment: 61,
  siblingEnrollment: 62,
  ownCancelledEnrollment: 63,
  siblingCancelledEnrollment: 64,
  ownPayment: 71,
  siblingPayment: 72,
  ownRefund: 81,
  siblingRefund: 82,
  expense: 91,
  ownInvitation: 101,
  siblingInvitation: 102,
} as const;

type ScenarioIds = Record<keyof typeof ID_NUMBERS, string> & { accounts: Record<UserRole, string> };

function buildIds(circuitNumber: number): ScenarioIds {
  const id = (item: number): string =>
    `00000000-0000-4000-8000-${String(circuitNumber * 1000 + item).padStart(12, '0')}`;
  const entries = Object.entries(ID_NUMBERS).map(([name, item]) => [name, id(item)]);

  return {
    ...(Object.fromEntries(entries) as Record<keyof typeof ID_NUMBERS, string>),
    accounts: {
      [UserRole.CIRCUIT_COORDINATOR]: id(11),
      [UserRole.CIRCUIT_ASSISTANT]: id(12),
      [UserRole.CONGREGATION_COORDINATOR]: id(13),
      [UserRole.CONGREGATION_ASSISTANT]: id(14),
    },
  };
}

export const OWN = buildIds(1);
export const FOREIGN = buildIds(2);

export function accountEmail(role: UserRole): string {
  return `${role.toLowerCase()}.${OWN.circuit.slice(-4)}@suoac.test`;
}

interface SeedInput {
  passwordHash: string;
  encryption: EncryptionService;
}

async function seedCircuit(
  prisma: PrismaClient,
  ids: ScenarioIds,
  circuitName: string,
  { passwordHash, encryption }: SeedInput,
): Promise<void> {
  const suffix = ids.circuit.slice(-4);
  const sibling = `${SIBLING_MARK} ${circuitName}`;
  const own = `Congregação Própria ${circuitName}`;
  const circuitId = ids.circuit;
  const createdById = ids.accounts.CIRCUIT_COORDINATOR;
  const deadline = new Date(Date.now() + 20 * DAY_MS);
  const pastDate = new Date(Date.now() - DAY_MS);

  await prisma.circuit.create({ data: { id: circuitId, name: circuitName, city: 'Campinas', state: 'SP' } });
  await prisma.congregation.createMany({
    data: [
      { id: ids.ownCongregation, code: `P${suffix}`, name: own, circuitId },
      { id: ids.siblingCongregation, code: `V${suffix}`, name: sibling, circuitId },
    ],
  });

  const congregationAccounts = [
    {
      id: ids.accounts.CONGREGATION_COORDINATOR,
      role: UserRole.CONGREGATION_COORDINATOR,
      congregationId: ids.ownCongregation,
    },
    {
      id: ids.accounts.CONGREGATION_ASSISTANT,
      role: UserRole.CONGREGATION_ASSISTANT,
      congregationId: ids.ownCongregation,
    },
    { id: ids.siblingAccount, role: UserRole.CONGREGATION_COORDINATOR, congregationId: ids.siblingCongregation },
  ];
  const circuitAccounts = [
    { id: ids.accounts.CIRCUIT_COORDINATOR, role: UserRole.CIRCUIT_COORDINATOR, congregationId: null },
    { id: ids.accounts.CIRCUIT_ASSISTANT, role: UserRole.CIRCUIT_ASSISTANT, congregationId: null },
  ];
  await prisma.user.createMany({
    data: [...circuitAccounts, ...congregationAccounts].map((account) => ({
      ...account,
      name: `Conta ${account.congregationId === ids.siblingCongregation ? sibling : circuitName}`,
      email: `${account.id === ids.siblingAccount ? 'vizinha' : account.role.toLowerCase()}.${suffix}@suoac.test`,
      passwordHash,
      circuitId,
    })),
  });
  await prisma.userCongregation.createMany({
    data: congregationAccounts.map(({ id, role, congregationId }) => ({ userId: id, role, congregationId })),
  });

  await prisma.event.createMany({
    data: [
      { id: ids.openEvent, status: EventStatus.OPEN, title: `Aberto ${circuitName}` },
      { id: ids.siblingEvent, status: EventStatus.OPEN, title: `Aberto ${sibling}`, allCongregations: false },
      { id: ids.draftEvent, status: EventStatus.DRAFT, title: `Rascunho ${circuitName}` },
      { id: ids.cancelledEvent, status: EventStatus.CANCELLED, title: `Cancelado ${circuitName}` },
    ].map((event) => ({
      ...event,
      type: EventType.REGIONAL_CONVENTION,
      ticketPrice: 40,
      registrationDeadline: deadline,
      paymentDeadline: deadline,
      venue: 'Salão de Assembleias',
      circuitId,
      createdById,
    })),
  });
  await prisma.eventCongregation.create({
    data: { eventId: ids.siblingEvent, congregationId: ids.siblingCongregation },
  });
  await prisma.eventDay.createMany({
    data: [
      { id: ids.openDay, eventId: ids.openEvent, dayNumber: 1 },
      { id: ids.openSecondDay, eventId: ids.openEvent, dayNumber: 2 },
      { id: ids.siblingDay, eventId: ids.siblingEvent, dayNumber: 1 },
      { id: ids.draftDay, eventId: ids.draftEvent, dayNumber: 1 },
      { id: ids.draftSecondDay, eventId: ids.draftEvent, dayNumber: 2 },
    ].map((day) => ({
      ...day,
      date: new Date(`${futureDate(30 + day.dayNumber)}T00:00:00Z`),
      label: `Dia ${day.dayNumber}`,
      departureTime: '06:00',
      returnTime: '18:00',
    })),
  });
  await prisma.bus.create({ data: { id: ids.bus, number: 1, eventDayId: ids.openDay } });

  await prisma.passenger.createMany({
    data: [
      { id: ids.ownEnrolledPassenger, congregationId: ids.ownCongregation, name: `Inscrito ${own}`, rg: '1111111' },
      {
        id: ids.siblingEnrolledPassenger,
        congregationId: ids.siblingCongregation,
        name: `Inscrito ${sibling}`,
        rg: '2222222',
      },
      { id: ids.ownFreePassenger, congregationId: ids.ownCongregation, name: `Livre ${own}`, rg: '3333333' },
      {
        id: ids.siblingFreePassenger,
        congregationId: ids.siblingCongregation,
        name: `Livre ${sibling}`,
        rg: '4444444',
      },
    ].map(({ rg, ...passenger }) => ({
      ...passenger,
      rgEncrypted: encryption.encrypt(rg),
      rgHash: encryption.hash(rg),
    })),
  });

  const ownEnrollment = { passengerId: ids.ownEnrolledPassenger, congregationId: ids.ownCongregation };
  const siblingEnrollment = { passengerId: ids.siblingEnrolledPassenger, congregationId: ids.siblingCongregation };
  await prisma.eventPassenger.createMany({
    data: [
      { ...ownEnrollment, id: ids.ownEnrollment, eventId: ids.openEvent },
      { ...siblingEnrollment, id: ids.siblingEnrollment, eventId: ids.openEvent },
      { ...ownEnrollment, id: ids.ownCancelledEnrollment, eventId: ids.cancelledEvent },
      { ...siblingEnrollment, id: ids.siblingCancelledEnrollment, eventId: ids.cancelledEvent },
    ].map((enrollment) => ({
      ...enrollment,
      totalAmount: 80,
      paidAmount: 40,
      paymentStatus: PaymentStatus.PARTIAL,
      registeredById: createdById,
    })),
  });
  await prisma.eventPassengerDay.createMany({
    data: [
      { eventPassengerId: ids.ownEnrollment, eventDayId: ids.openDay, busId: ids.bus, seatNumber: 1 },
      { eventPassengerId: ids.siblingEnrollment, eventDayId: ids.openDay, busId: ids.bus, seatNumber: 2 },
    ],
  });
  await prisma.payment.createMany({
    data: [
      { id: ids.ownPayment, eventPassengerId: ids.ownEnrollment },
      { id: ids.siblingPayment, eventPassengerId: ids.siblingEnrollment },
    ].map((payment) => ({ ...payment, amount: 40, paidAt: pastDate, registeredById: createdById })),
  });
  await prisma.refund.createMany({
    data: [
      { id: ids.ownRefund, congregationId: ids.ownCongregation },
      { id: ids.siblingRefund, congregationId: ids.siblingCongregation },
    ].map((refund) => ({
      ...refund,
      eventId: ids.cancelledEvent,
      amount: 10,
      refundedAt: pastDate,
      registeredById: createdById,
    })),
  });
  await prisma.expense.create({
    data: {
      id: ids.expense,
      eventId: ids.openEvent,
      description: `Despesa ${circuitName}`,
      amount: 100,
      category: ExpenseCategory.OTHER,
      incurredAt: pastDate,
      registeredById: createdById,
    },
  });
  await prisma.invitation.createMany({
    data: [
      { id: ids.ownInvitation, congregationId: ids.ownCongregation, name: `Convidado ${own}` },
      { id: ids.siblingInvitation, congregationId: ids.siblingCongregation, name: `Convidado ${sibling}` },
    ].map((invitation) => ({
      ...invitation,
      email: `convite.${invitation.id.slice(-4)}@suoac.test`,
      role: UserRole.CONGREGATION_ASSISTANT,
      tokenHash: invitation.id,
      expiresAt: deadline,
      circuitId,
      createdById,
    })),
  });
}

/** Dois circuitos iguais: o que vale para o próprio recurso existe também do lado de fora. */
export async function seedScenario(prisma: PrismaClient, input: SeedInput): Promise<void> {
  await seedCircuit(prisma, OWN, 'Circuito Próprio', input);
  await seedCircuit(prisma, FOREIGN, FOREIGN_CIRCUIT_MARK, input);
}
