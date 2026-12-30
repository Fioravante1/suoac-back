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
# O processo roda como `node`, sem root. A marca fica em /app/.state, a única
# pasta de /app em que esse usuário escreve (criada no Dockerfile). Não use
# /tmp: se virar tmpfs, a marca some no reinício e a proteção acima se perde.
#
# O Prisma é chamado direto, sem `npx`: se ele faltar na imagem, o start falha
# na hora em vez de baixar um pacote da internet.
#
# A regra completa está em `.claude/rules/prisma-e-banco.md`.
# ============================================================
set -e

MIGRATIONS_MARKER=/app/.state/migrations-applied

if [ ! -f "$MIGRATIONS_MARKER" ]; then
  node_modules/.bin/prisma migrate deploy
  touch "$MIGRATIONS_MARKER"
fi

exec node dist/main.js
