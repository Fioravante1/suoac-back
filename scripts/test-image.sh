#!/usr/bin/env bash
# Constrói a imagem de produção e confere, contra um PostgreSQL vazio e descartável, o que só o deploy mostraria:
# o processo sem root, as migrations aplicadas pelo entrypoint e as rotas /health e /ready.
#
# Uso (precisa do Docker):
#   npm run test:image
set -euo pipefail

cd "$(dirname "$0")/.."

# O PID no nome deixa duas execuções conviverem na mesma máquina.
NAME="suoac-image-test-$$"
IMAGE="$NAME:local"
API="$NAME-api"
DB="$NAME-db"
DB_URL="postgresql://suoac:suoac_test@$DB:5432/suoac_test"

cleanup() {
  local status=$?

  if [[ "$status" -ne 0 ]]; then
    echo "--- log da API ---" >&2
    docker logs "$API" >&2 2>&1 || true
  fi

  docker rm --force --volumes "$API" "$DB" >/dev/null 2>&1 || true
  docker network rm "$NAME" >/dev/null 2>&1 || true
  docker image rm "$IMAGE" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() {
  echo "FALHOU: $1" >&2
  exit 1
}

# Repete o comando a cada segundo, porque não há como saber de antemão quando o serviço fica pronto.
wait_for() {
  local description="$1"
  shift
  timeout 60 bash -c 'until "$@" >/dev/null 2>&1; do sleep 1; done' _ "$@" || fail "$description não ficou pronto em 60 s"
}

./scripts/pull-postgres.sh
docker build --tag "$IMAGE" .
docker network create "$NAME" >/dev/null

docker run --detach --name "$DB" --network "$NAME" --tmpfs /var/lib/postgresql/data \
  --env POSTGRES_USER=suoac --env POSTGRES_PASSWORD=suoac_test --env POSTGRES_DB=suoac_test \
  postgres:16-alpine >/dev/null
# Por TCP: o servidor temporário da inicialização da imagem só escuta no socket.
wait_for "O banco" docker exec "$DB" pg_isready --host 127.0.0.1 --username suoac

# Segredos deterministicos, só deste teste: o banco nasce e morre aqui.
docker run --detach --name "$API" --network "$NAME" \
  --env DATABASE_URL="$DB_URL" --env DIRECT_URL="$DB_URL" \
  --env JWT_SECRET=image-test-jwt-secret-with-at-least-32-characters \
  --env JWT_REFRESH_SECRET=image-test-refresh-secret-with-at-least-32-chars \
  --env PASSWORD_PEPPER=image-test-pepper-with-at-least-32-characters \
  --env ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \
  --env RG_HASH_KEY=fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210 \
  --env FRONTEND_URL=http://localhost:3000 --env RESEND_API_KEY=re_image_test \
  --env EMAIL_FROM='SUOAC <teste@example.com>' --env PORT=8080 \
  "$IMAGE" >/dev/null

# De dentro do container e em 127.0.0.1, como o healthcheck do Coolify.
wait_for "/health" docker exec "$API" wget -q -O /dev/null http://127.0.0.1:8080/health
docker exec "$API" wget -q -O /dev/null http://127.0.0.1:8080/ready || fail "/ready não respondeu 200"
echo "ok: /health e /ready respondem 200"

[[ "$(docker exec "$API" id -un)" == "node" ]] || fail "o container não roda como node"
echo "ok: roda como node, sem root"

EXPECTED="$(find prisma/migrations -mindepth 1 -maxdepth 1 -type d | wc -l)"
APPLIED="$(docker exec "$DB" psql -U suoac -d suoac_test -Atc \
  'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL')"
[[ "$APPLIED" -eq "$EXPECTED" ]] || fail "$APPLIED de $EXPECTED migrations aplicadas"
echo "ok: $APPLIED migrations aplicadas"

docker exec "$API" test -f /app/.state/migrations-applied || fail "a marca de migration não foi gravada"
echo "ok: marca de migration gravada"
