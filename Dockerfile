# ============================================================
# Stage 1: Dependências completas (build)
# ============================================================
FROM node:24-alpine AS deps

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY prisma ./prisma
COPY prisma.config.ts ./
COPY tsconfig*.json ./
RUN npx prisma generate

# ============================================================
# Stage 2: Build
# ============================================================
FROM node:24-alpine AS build

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/src/generated ./src/generated
COPY . .

RUN npm run build

# ============================================================
# Stage 3: Dependências de execução
# ============================================================
# O Prisma CLI e o dotenv ficam em `dependencies`: o entrypoint aplica as
# migrations dentro do container, e `prisma.config.ts` importa o dotenv.
FROM node:24-alpine AS prod-deps

WORKDIR /app

COPY package*.json ./
# O npm mantém o TypeScript por ser peer opcional do @prisma/client, que só o usa
# para gerar o client.
RUN npm ci --omit=dev && rm -rf node_modules/typescript

# ============================================================
# Stage 4: Produção
# ============================================================
FROM node:24-alpine AS prod

WORKDIR /app

ENV NODE_ENV=production

# O código fica com o root, e o processo só o lê. A única pasta em que o usuário
# `node` escreve dentro de /app é a da marca de migration.
RUN install -d -o node -g node /app/.state

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./
COPY --from=build /app/prisma/schema.prisma ./prisma/
COPY --from=build /app/prisma/migrations ./prisma/migrations
COPY --from=build /app/prisma.config.ts ./
COPY --from=build /app/scripts/docker-entrypoint.sh ./scripts/

USER node

EXPOSE 8080

# Aplica as migrations pendentes no primeiro start do container e sobe a API.
# O porquê está no próprio script.
CMD ["sh", "scripts/docker-entrypoint.sh"]
