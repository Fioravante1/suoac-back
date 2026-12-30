#!/usr/bin/env bash
# Garante a imagem do PostgreSQL usada nos testes, tentando mais de um servidor.
#
# Os servidores públicos limitam downloads anônimos, e as máquinas do GitHub Actions dividem o mesmo limite: o CI já
# caiu por isso com o Docker Hub e com o ECR. Com a imagem já presente, não baixa nada.
set -euo pipefail

IMAGE="postgres:16-alpine"
SOURCES=("public.ecr.aws/docker/library/$IMAGE" "docker.io/library/$IMAGE")

if docker image inspect "$IMAGE" >/dev/null 2>&1; then
  exit 0
fi

for source in "${SOURCES[@]}"; do
  if docker pull --quiet "$source"; then
    docker tag "$source" "$IMAGE"
    exit 0
  fi

  echo "Não foi possível baixar de $source; tentando o próximo servidor." >&2
done

echo "Nenhum servidor entregou a imagem $IMAGE." >&2
exit 1
