import type { Prisma } from '../generated/prisma/client';

/**
 * Trava a conta até o fim da transação: o papel conferido é o mesmo que está gravado na hora da escrita.
 * O que foi lido antes da trava pode ter mudado e precisa ser relido depois dela.
 *
 * É `FOR NO KEY UPDATE`, e não `FOR UPDATE`, por causa da auditoria: o registro referencia a conta de quem
 * age e pega nela a trava de chave estrangeira, que só o `FOR UPDATE` bloqueia. Com ele, duas pessoas
 * editando a conta uma da outra ao mesmo tempo esperariam entre si, e o banco derrubaria uma delas. Outra
 * edição, desativação ou troca de papel da mesma conta continua esperando.
 */
export async function lockUser(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
}

/**
 * Trava as contas numa ordem só. É para a troca de e-mail: a coluna é única, então o próprio banco sobe a
 * trava da conta alterada para a mais forte, que bloqueia a auditoria feita por ela. Travar também quem age,
 * sempre na mesma ordem, faz duas trocas cruzadas correrem uma depois da outra.
 */
export async function lockUsersInOrder(tx: Prisma.TransactionClient, userIds: string[]): Promise<void> {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ANY(${userIds}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
}
