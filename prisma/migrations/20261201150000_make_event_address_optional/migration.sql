-- SUC-112: o formulário novo de evento informa só o local (`venue`).
--
-- Aditiva e retrocompatível: só remove o NOT NULL de `address`, `city` e `state`, sem reescrever linhas.
-- Os eventos existentes seguem com os valores; os novos podem vir sem eles, e o recibo e o relatório
-- financeiro em PDF usam a cidade e o estado do circuito quando o evento não os tem.

-- AlterTable
ALTER TABLE "events" ALTER COLUMN "address" DROP NOT NULL,
ALTER COLUMN "city" DROP NOT NULL,
ALTER COLUMN "state" DROP NOT NULL;
