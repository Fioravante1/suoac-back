-- SUC-81 (contract do SUC-77): remove a coluna legada `users.refresh_token_hash`.
--
-- Contract puro, destrutivo. So e seguro porque o SUC-77 ja esta em producao: a
-- sessao vive em `sessions` desde a migration 20261025140000_add_sessions, e
-- nenhuma versao no ar le ou grava esta coluna. Se rodar com uma versao anterior
-- ao SUC-77 ainda no ar, o login e o refresh dela falham.
--
-- Nao ha dado a preservar: o valor era o hash do refresh token do formato antigo,
-- que nenhum codigo aceita mais.
--
-- Reversao: ALTER TABLE "users" ADD COLUMN "refresh_token_hash" VARCHAR(255);
-- A coluna volta vazia, que e o que o codigo do SUC-77 em diante espera.

-- AlterTable
ALTER TABLE "users" DROP COLUMN "refresh_token_hash";
