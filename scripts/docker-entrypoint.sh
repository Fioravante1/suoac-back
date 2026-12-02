#!/bin/sh
# ============================================================
# Ponto de entrada do container (staging e produção, no Coolify)
# ============================================================
# Aplica as migrations pendentes uma vez por container e sobe a API.
#
# Por que no start, e não no pre-deploy do Coolify: o pre-deploy roda com
# `docker exec` no container ANTIGO, que tem a pasta de migrations da versão
# anterior. As migrations novas nunca seriam aplicadas.
#
# Por que só no primeiro start: o container que está no ar pode reiniciar
# (crash, reboot da VPS) depois que um deploy falhou numa migration. O banco
# fica com essa migration marcada como falha, e um novo `migrate deploy`
# recusaria com P3009 — a versão que estava servindo não voltaria. A marca no
# disco do container faz o reinício pular a migration; um deploy cria um
# container novo, sem a marca, e a migration roda.
#
# Se a migration falhar, o processo sai antes de a API escutar: o healthcheck
# não passa, e o rolling update do Coolify mantém a versão anterior no ar.
#
# A regra completa está em `.claude/rules/prisma-e-banco.md`.
# ============================================================
set -e

MIGRATIONS_MARKER=/app/.migrations-applied

if [ ! -f "$MIGRATIONS_MARKER" ]; then
  npx prisma migrate deploy
  touch "$MIGRATIONS_MARKER"
fi

exec node dist/main.js
