#!/usr/bin/env bash
# Executa a suite E2E contra um PostgreSQL 16 isolado do banco de desenvolvimento.
#
# Localmente, sobe e derruba o conteiner de `docker-compose.test.yml` automaticamente.
# No CI, quando `CI_E2E_EXTERNAL_DB=1` esta definido (service container do GitHub Actions),
# pula o ciclo do Docker Compose e usa diretamente o Postgres ja disponibilizado.
#
# Uso:
#   npm run test:e2e
#   npm run test:e2e -- test/auth.e2e-spec.ts
set -euo pipefail

cd "$(dirname "$0")/.."

export NODE_ENV="test"
export DATABASE_URL="${DATABASE_URL:-postgresql://suoac:suoac_test@127.0.0.1:5433/suoac_test}"
# `prisma.config.ts` prioriza `DIRECT_URL` sobre `DATABASE_URL`; igualar as duas impede
# que um `.env.test` local redirecione a migration para outro banco.
export DIRECT_URL="$DATABASE_URL"

# Guarda contra apontamento acidental para o banco de desenvolvimento, staging ou producao.
if [[ "$DATABASE_URL" != *"suoac_test"* ]] || [[ "$DATABASE_URL" != *"127.0.0.1"* && "$DATABASE_URL" != *"localhost"* ]]; then
  echo "Recusando rodar E2E: DATABASE_URL precisa apontar para o banco local suoac_test." >&2
  exit 1
fi

# Segredos deterministicos apenas para a suite de teste (evita depender de `.env.test`).
export JWT_SECRET="${JWT_SECRET:-e2e-jwt-secret-with-at-least-32-characters-0001}"
export JWT_REFRESH_SECRET="${JWT_REFRESH_SECRET:-e2e-jwt-refresh-secret-with-at-least-32-chars-0002}"
export PASSWORD_PEPPER="${PASSWORD_PEPPER:-e2e-password-pepper-with-at-least-32-characters-0003}"
export ENCRYPTION_KEY="${ENCRYPTION_KEY:-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef}"
export RG_HASH_KEY="${RG_HASH_KEY:-fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210}"
export FRONTEND_URL="${FRONTEND_URL:-http://localhost:3000}"
export LOG_LEVEL="${LOG_LEVEL:-silent}"

cleanup() {
  if [[ "${CI_E2E_EXTERNAL_DB:-0}" != "1" ]]; then
    docker compose -p suoac-test -f docker-compose.test.yml down -v >/dev/null 2>&1 || true
  fi
}

if [[ "${CI_E2E_EXTERNAL_DB:-0}" != "1" ]]; then
  if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    echo "Os testes E2E precisam do Docker instalado e com o daemon ativo." >&2
    exit 1
  fi

  trap cleanup EXIT
  docker compose -p suoac-test -f docker-compose.test.yml up -d --wait
fi

npx prisma migrate deploy
# Prisma 7 carrega o query compiler WASM via `import()` dinâmico preservado por `module: nodenext`.
NODE_OPTIONS="${NODE_OPTIONS:+${NODE_OPTIONS} }--experimental-vm-modules" \
  npx jest --config ./test/jest-e2e.json --runInBand "$@"
