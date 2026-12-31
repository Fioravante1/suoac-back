# SUOAC Backend

Backend do projeto **SUOAC (Sistema Unificado de Organização e Agendamento de Consultas)**.

Este projeto é construído com tecnologias modernas para garantir alta performance, tipagem rigorosa e facilidade de desenvolvimento.

## 🚀 Tecnologias e Stack

- **Node.js**: `v24.x`
- **Linguagem**: [TypeScript](https://www.typescriptlang.org/) `v6` (strict mode, `module: nodenext`)
- **Framework**: [NestJS](https://nestjs.com/) `v11`
- **Adaptador HTTP**: [Fastify](https://fastify.dev/) (para maior performance em comparação ao Express)
- **ORM**: [Prisma](https://www.prisma.io/) `v7` (utilizando a nova arquitetura com Driver Adapters)
- **Banco de Dados**: [PostgreSQL 16](https://www.postgresql.org/)
- **Infraestrutura**: Docker & Docker Compose
- **Documentação da API**: [Swagger / OpenAPI 3.0](https://swagger.io/) via `@nestjs/swagger`
- **Logging**: [Pino](https://getpino.io/) via `nestjs-pino` (JSON estruturado em prod, `pino-pretty` em dev)
- **Geração de documentos**: [pdfmake](https://github.com/bpampuch/pdfmake) e [pdf-lib](https://pdf-lib.js.org/) (PDF), [write-excel-file](https://www.npmjs.com/package/write-excel-file) (XLSX — exportações financeiras)
- **Qualidade de Código**: ESLint (Flat Config com regras strict) + Prettier + EditorConfig

## 🛠 Pré-requisitos

- **Docker** e **Docker Compose** — para subir o banco PostgreSQL
- **Node.js v24** (conforme `.nvmrc`) — para rodar a API e scripts localmente

## ⚙️ Como Levantar o Ambiente (Setup)

### 1. Configurar Variáveis de Ambiente

Execute o script de setup para gerar o `.env` automaticamente a partir do `.env.example` (inclui geração do `PASSWORD_PEPPER`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `ENCRYPTION_KEY` e `RG_HASH_KEY`):

```bash
npm run setup:env
```

### 2. Subir o Banco de Dados

```bash
docker compose up -d
```

Isso sobe o container `suoac-db` (PostgreSQL 16) na porta `5432`.

### 3. Rodar Migrations e Seed

```bash
npm run db:migrate    # Cria/aplica migrations no banco local
npm run db:seed       # Popula com dados iniciais de dev
```

As contas locais estão em `prisma/seeds/dev.ts`, com senhas que só valem no banco desta máquina: o seed de
desenvolvimento recusa qualquer banco fora de `localhost`/`127.0.0.1`.

### 4. Iniciar a API

```bash
npm run start:dev
```

A API estará disponível em: `http://localhost:8080`

## 🗄️ Banco de Dados — Operações por Ambiente

> **Migrations em staging e produção são aplicadas pelo deploy, automaticamente.** O container sobe por
> `scripts/docker-entrypoint.sh`, que roda `npx prisma migrate deploy` **antes** de a API escutar, e a nova
> versão só recebe tráfego depois de passar no healthcheck. Se a migration falhar, o deploy é abortado e a
> versão anterior continua servindo. Os comandos manuais abaixo seguem valendo para desenvolvimento e para
> situação excepcional — não para o dia a dia.

Todas as operações de banco são feitas através do script unificado `scripts/db.sh`, com aliases no `package.json`:

### Ambientes

| Ambiente | Banco | Arquivo de Env | Descrição |
|----------|-------|----------------|-----------|
| `dev` | Docker local `:5432` | `.env` | Desenvolvimento local |
| `test` | Docker local `:5433` | `.env.test` | Testes E2E (isolado) |
| `staging` | Neon (pooler) | `.env.staging` | Homologação (VPS, Coolify) |
| `prod` | Neon (pooler) | `.env.production` | Produção (VPS, Coolify) |

### Comandos

```bash
# ── Desenvolvimento (dev) ────────────────────────────────────
npm run db:migrate          # Cria/aplica migrations (prisma migrate dev)
npm run db:seed             # Popula com dados de desenvolvimento
npm run db:status           # Verifica status das migrations
npm run db:reset            # Reseta banco (apaga tudo e recria)
npm run db:studio           # Abre Prisma Studio (GUI)
npm run db:push             # Sincroniza schema sem criar migration

# ── Staging (homologação) ────────────────────────────────────
npm run db:migrate:staging  # Aplica migrations pendentes (migrate deploy)
npm run db:seed:staging     # Roda seed de staging

# ── Produção ─────────────────────────────────────────────────
npm run db:migrate:prod     # Aplica migrations pendentes (migrate deploy)
npm run db:seed:prod        # Roda seed de produção
```

> **⚠️ Safety nets:** Staging pede confirmação interativa. Produção exige digitar `prod` para confirmar. Os comandos `reset` e `push` funcionam **apenas em dev**.

### Uso direto do script (sem npm)

```bash
./scripts/db.sh migrate dev       # Equivalente a npm run db:migrate
./scripts/db.sh seed staging      # Equivalente a npm run db:seed:staging
./scripts/db.sh status prod       # Status das migrations em produção
./scripts/db.sh reset dev         # Reset do banco local
```

### Índice do RG e recálculo (SUC-94)

O índice `passengers.rg_hash` é o HMAC-SHA256 do RG normalizado com a `RG_HASH_KEY`, e toda busca por RG
(busca, duplicidade na criação, troca de RG, checagem entre congregações na inscrição) usa só esse índice.
O índice antigo (SHA-256 puro) já foi recalculado e removido da busca.

O script `scripts/rehash-rg-hmac.ts` fica para quando for preciso recalcular o índice, por exemplo numa troca
da `RG_HASH_KEY`. Ele decifra o RG de cada passageiro (`ENCRYPTION_KEY`) e grava o HMAC numa transação só, em
lotes. Se algum RG não decifrar, desfaz tudo e informa o `id`; colisões de RG na mesma congregação e RGs
alterados durante a execução também desfazem tudo. Exige exatamente um modo; sem flag ou com mais de uma,
mostra o uso e sai com código 1. É idempotente. A partir da raiz do repositório:

```bash
# NODE_ENV escolhe o arquivo (.env.staging ou .env.production). O arquivo precisa ter DIRECT_URL (ou
# DATABASE_URL), ENCRYPTION_KEY e RG_HASH_KEY.
NODE_ENV=staging npx ts-node scripts/rehash-rg-hmac.ts --dry-run   # relata e confere, sem gravar
NODE_ENV=staging npx ts-node scripts/rehash-rg-hmac.ts --apply     # grava, numa transação
NODE_ENV=staging npx ts-node scripts/rehash-rg-hmac.ts --verify    # sai com código 1 se algum índice divergir
```

**Atenção:** a `RG_HASH_KEY` do arquivo `.env` local precisa ser **a mesma** do Coolify (copie do 1Password).
Se for outra, `--apply` e `--verify` passam, mas a API não acha ninguém pelo RG. Depois do `--verify`, confira
pela API buscando um RG conhecido.

**Se o script abortar com `RehashCollisionError`:** dois passageiros da mesma congregação têm o mesmo RG, e o
recálculo os deixaria com o mesmo índice. Não há fusão automática. Para cada par listado (só ids, nunca o RG):

1. conferir as inscrições e os pagamentos dos dois registros;
2. juntar à mão, mantendo o registro **mais antigo** (`created_at`), e remover o outro;
3. rodar o `--apply` de novo.

**Trocar a `RG_HASH_KEY`** deixa invisíveis, até o recálculo, os registros gravados com o HMAC da chave antiga,
e o risco de duplicado volta. Uma troca de chave exige uma transição em que a busca aceite as duas chaves, ou
parar as escritas de passageiro até o recálculo terminar.

### Docker Compose

```bash
docker compose up -d                                      # Banco de dev (porta 5432)
docker compose -f docker-compose.test.yml up -d           # Banco de testes E2E (porta 5433)
docker compose down                                       # Para o banco de dev
docker compose -f docker-compose.test.yml down             # Para o banco de testes
```

## 🚀 Deploy (Coolify na VPS)

A API roda numa VPS gerenciada pelo [Coolify](https://coolify.io/), com um app por ambiente, cada um
ligado a uma branch do Git:

| Ambiente | Branch | Domínio | `NODE_ENV` | Swagger | Logs |
|----------|--------|---------|------------|---------|------|
| **production** | `main` | `api.suoac.com` | `production` | Desabilitado | JSON (stdout) |
| **staging** | `develop` | `api-staging.suoac.com` | `staging` | Habilitado (`/api/docs`) | JSON (stdout) |

O fluxo de um deploy:

1. Um push na branch dispara o webhook do GitHub, e o Coolify faz o build do `Dockerfile` na própria VPS.
2. O container novo sobe ao lado do antigo (rolling update) e aplica as migrations pendentes.
3. O Coolify espera o healthcheck (`GET /health`) passar. Só então o proxy (Traefik) passa a mandar
   tráfego para o container novo, e o antigo é desligado.
4. Se o container novo não passar no healthcheck, ele é descartado e o antigo continua servindo.

### Migrations no deploy

O `CMD` do `Dockerfile` roda `scripts/docker-entrypoint.sh`, que aplica as migrations antes de iniciar a
API:

| Aspecto | Comportamento |
|---------|---------------|
| Quando roda | No primeiro start do container novo, antes de a API escutar e enquanto o antigo ainda serve |
| Se falhar | O processo sai, o healthcheck não passa e o Coolify mantém a versão anterior no ar |
| Reinício | O reinício do mesmo container (crash, reboot da VPS) **pula** a migration: o script grava uma marca no disco do container depois de aplicar |
| Usuário | O container roda como `node`, sem root. A marca fica em `/app/.state`, a única pasta de `/app` em que ele escreve |
| Conexão | `DIRECT_URL` (conexão direta do Neon), resolvida pelo `prisma.config.ts` — nunca o pooler |
| Comando | `migrate deploy`: aplica o que está pendente, sem criar migration e sem shadow database |
| Idempotência | Deploy sem migration pendente responde "No pending migrations to apply" e segue |

O reinício pula a migration por segurança: depois de um deploy que falhou numa migration, o banco fica com
ela registrada como falha, e um novo `migrate deploy` recusaria com P3009 — o container que estava servindo
não voltaria. O pre-deployment command do Coolify **não** serve para migration: ele roda no container
antigo, que tem a pasta de migrations da versão anterior.

**Consequência que muda como se escreve migration:** a migration roda enquanto a versão **antiga** ainda
está no ar, então toda migration precisa ser compatível com o código anterior. Mudança destrutiva
(remover ou renomear coluna, trocar tipo, tornar `NOT NULL`) exige dois deploys — expand e depois
contract. A regra completa está em [`.claude/rules/prisma-e-banco.md`](./.claude/rules/prisma-e-banco.md).

**Proteção contra migration pendurada**, em duas camadas — deploy travado é pior que deploy falho, porque
ninguém é avisado:

| Camada | Onde | Papel |
|--------|------|-------|
| `lock_timeout = 15s` | `prisma.config.ts` | Primeira linha: a migration desiste quando está esperando um lock, que é a causa comum. Falha com `canceling statement due to lock timeout` |
| Janela do healthcheck (~600 s) | App no Coolify | Teto do tempo total: migration longa, rede ruim, provedor lento. Start period de 15 s mais 60 tentativas a cada 10 s |

`statement_timeout` não é definido de propósito — mataria no meio uma migration legitimamente longa
(índice grande, backfill). O `lock_timeout` vale apenas para o CLI do Prisma; a aplicação em runtime monta
a própria conexão e não é afetada.

### Conteúdo da imagem

A imagem final leva só o que a execução usa: `dist/`, as dependências de `dependencies`, o schema, as migrations,
o `prisma.config.ts` e o entrypoint. O `prisma` e o `dotenv` ficam em `dependencies` porque a migration roda dentro
do container. Seeds, testes, scripts e ferramentas de desenvolvimento ficam fora: **o seed roda da máquina de quem
opera** (`npm run db:seed:*`), nunca do container.

`npm run test:image` constrói a imagem e confere, com um banco vazio e descartável, o usuário sem root, as
migrations e as rotas `/health` e `/ready`. O CI roda o mesmo comando em todo PR.

### Workflow de branches

```
develop  ← desenvolvimento e homologação
  │
  └──▶ main  ← produção (merge via PR)
```

1. Desenvolva na branch `develop` (ou feature branches mergeadas em `develop`)
2. O Coolify faz deploy automático de `develop` no ambiente de staging
3. Após validação, abra PR de `develop` → `main`
4. O merge dispara deploy automático em produção

### Configuração no Coolify

Cada app tem suas próprias variáveis de ambiente, marcadas como **só de runtime**: elas não entram no
build da imagem.
- `DATABASE_URL`, `DIRECT_URL` — URLs do banco (Neon ou outro PostgreSQL)
- `NODE_ENV` — `staging` ou `production`
- `PORT` — porta da API: `8080`, a mesma que o app expõe no Coolify
- `PASSWORD_PEPPER`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `ENCRYPTION_KEY`, `RG_HASH_KEY` — secrets (gerar valores únicos por environment). `RG_HASH_KEY` (32 bytes, 64 hex) é a chave do HMAC-SHA256 do índice de busca do RG (`passengers.rg_hash`); precisa ser diferente da `ENCRYPTION_KEY`, e o boot falha se faltar ou se for igual a ela. Trocá-la deixa os registros com o HMAC da chave antiga invisíveis até o recálculo (`scripts/rehash-rg-hmac.ts`) e traz de volta o risco de duplicado; exige uma transição que aceite as duas chaves ou parar as escritas até o recálculo (ver a seção do índice do RG abaixo)
- `LOG_LEVEL` — nível de log (recomendado: `info` para ambos)
- `ALLOWED_ORIGINS` — origens CORS (comma-separated, ex: `https://suoac.example.com`)
- `RATE_LIMIT_MAX` — requests por minuto por visitante nas rotas em geral (default: `100`)
- `AUTH_RATE_LIMIT_MAX` — requests por minuto por visitante em `/auth/login` e `/auth/refresh` (default: `10`)
- `BFF_SECRET` — segredo compartilhado (≥ 32 chars, único por ambiente) com o `suoac-front` na Vercel para autenticar `X-Client-IP` no rate limit (SUC-47). Opcional quando ausente (fallback para `request.ip`); falha no boot se definido com menos de 32 caracteres
- `FRONTEND_URL` — base dos links enviados por e-mail (obrigatória). Produção: `https://suoac.com`; staging: `https://staging.suoac.com`. O link de recuperação é `${FRONTEND_URL}/reset-password?token=...`
- `RESEND_API_KEY`, `EMAIL_FROM` — credenciais do Resend (obrigatórias fora de dev/test). Uma chave por ambiente, para poder revogar staging sem derrubar produção. Remetente do projeto: `SUOAC <nao-responda@mail.suoac.com>`
- `PASSWORD_RESET_MAX_PER_HOUR` — solicitações de recuperação de senha por hora, por e-mail (default: `3`)
- `CIRCUIT_SIGNUP_MAX_PER_HOUR` — tentativas de autocadastro de circuito por hora, por e-mail (default: `5`)

Fora do Coolify, usadas apenas pelos seeds, sem valor reserva (ausentes ou vazias, o seed falha antes de gravar):

- `ADMIN_EMAIL` e `ADMIN_PASSWORD` — produção (`npm run db:seed:prod`). Criam o primeiro coordenador, com troca de senha obrigatória no primeiro acesso. Se a conta já existe, o seed não a altera.
- `STAGING_SEED_PASSWORD` — staging (`npm run db:seed:staging`). Senha provisória de todas as contas do seed, com troca obrigatória. Rodar de novo **redefine a senha dessas contas e encerra as sessões delas**. O `scripts/create-staging-test-users.ts` usa a mesma variável.

A relação completa de variáveis, com comentários explicando cada uma, está no `.env.example`. Os arquivos por ambiente (`.env`, `.env.test`, `.env.staging`, `.env.production`) são locais e git-ignored: servem para rodar CLI e scripts contra cada banco, e **não** reproduzem os segredos que vivem no Coolify.

O healthcheck de cada app é configurado no Coolify: `GET /health` em `127.0.0.1:8080`. O host precisa ser `127.0.0.1`, não `localhost`: o `wget` da imagem Alpine resolve `localhost` para `::1`, e a API escuta só em IPv4 (`0.0.0.0`).

| Rota pública | Responde | Uso |
|--------------|----------|-----|
| `GET /health` | `200` enquanto o processo está no ar, sem tocar no banco | Healthcheck do container |
| `GET /ready` | `200` com o banco acessível; `503` sem ele ou se ele não responder em 2 s, sem detalhe do erro | Monitoramento externo e conferência depois do deploy |

**Não aponte o healthcheck do container para `/ready`.** Uma queda do banco marcaria a API como doente e a
reiniciaria à toa, sem trazer o banco de volta.

## 📖 Documentação da API (Swagger)

Em ambiente de desenvolvimento, a documentação interativa da API está disponível em:

```
http://localhost:8080/api/docs
```

A documentação é gerada automaticamente a partir dos DTOs e controllers via CLI plugin do `@nestjs/swagger` — não é necessário adicionar `@ApiProperty()` manualmente nos DTOs.

> **Nota:** O Swagger é desabilitado automaticamente quando `NODE_ENV=production`.

O mesmo contrato fica versionado em `docs/openapi.json`, e o frontend gera dele os tipos das respostas. Depois de
mudar rota, DTO ou resposta:

```bash
npm run openapi:export   # grava docs/openapi.json, sem banco, sem servidor e sem .env
npm run openapi:check    # confere se o arquivo está em dia (roda no CI)
```

## 🔒 Segurança

O backend implementa múltiplas camadas de segurança para produção:

- **CORS**: Origens controladas via `ALLOWED_ORIGINS`. Em dev, aceita `localhost` com qualquer porta. Em staging/prod, fail-closed (sem origins configuradas = nenhuma permitida).
- **Helmet**: Security headers (X-Content-Type-Options, X-Frame-Options, etc.) habilitados em todos os ambientes. CSP habilitado apenas em produção (desabilitado em dev/staging para permitir Swagger UI).
- **Rate Limiting (SUC-47)**: dois limiters em memória (`@fastify/rate-limit`) com o mesmo `keyGenerator` (`src/common/rate-limit/rate-limit-key.util.ts`):
  - **Global**: `RATE_LIMIT_MAX` (default `100` req/min por visitante — confortável para uso intenso de dashboard/listagens, ~5–15 req/min típicos, sem abrir margem para abuso).
  - **Autenticação (`/auth/login` e `/auth/refresh`)**: `AUTH_RATE_LIMIT_MAX` (default `10` req/min por visitante — anti brute-force/credential stuffing). Recuperação de senha, autocadastro e troca de senha usam limites persistentes próprios por e-mail/usuário.
  - **Login, por conta (SUC-177)**: além do limite por IP, erros seguidos para um mesmo e-mail abrem uma espera crescente, de 15 s no quinto erro até o teto de 2 min (`src/auth/login-throttle.constants.ts`). Durante a espera, `POST /auth/login` responde `429` com `code: LOGIN_THROTTLED`, `retryAfterSeconds` e o cabeçalho `Retry-After`, e nem a senha certa é aceita. A contagem zera com login certo, redefinição de senha pelo e-mail ou 15 min sem erros. E-mail sem conta e conta desativada contam e respondem igual. O aceite de convite por quem já tem conta (`POST /invitations/:token/acceptances`) usa a mesma contagem e a mesma resposta. O estado vive em `login_throttles`, com o e-mail guardado só como HMAC (chave derivada do `PASSWORD_PEPPER`), e um job apaga de hora em hora o que venceu.
  - **Chave de rate limit atrás do BFF**: o `suoac-front` (Vercel) envia `X-BFF-Secret` (igual a `BFF_SECRET`) e `X-Client-IP` (IP do visitante). A API compara o segredo em tempo constante (`crypto.timingSafeEqual`) e valida o IP com `net.isIP`: quando válidos, a chave é `bff:<ip>`; em qualquer outro caso (chamada direta sem segredo, segredo inválido, `BFF_SECRET` não configurado ou IP malformado), `X-Client-IP` é ignorado e a chave cai em `ip:<request.ip>`. Com `trustProxy: true` e a porta da API acessível apenas via Traefik do Coolify, clientes externos não conseguem forjar nem `X-Forwarded-For` nem `X-Client-IP`.
- **Logs sem dado pessoal nem token (SUC-175)**: a URL é gravada sem a query string e com o token de convite mascarado; as mensagens usam ids ou, sem usuário, um HMAC curto do e-mail. Uma última passagem mascara e-mail e token de convite que cheguem dentro de mensagens de erro (`src/common/logger/log-redaction.util.ts`).
- **Filtro Global de Exceções**: Erros do Prisma (P2002, P2003, P2025) mapeados para HTTP status codes adequados. Stacktraces nunca expostos ao client.

### Recuperação de senha

Três endpoints públicos, todos com o token no corpo da requisição — nunca na URL, que entra em log de acesso, histórico do navegador e cabeçalho `Referer`:

| Endpoint | Resposta |
|----------|----------|
| `POST /auth/password-reset-requests` | `204` sempre; `429` acima do limite |
| `POST /auth/password-reset-verifications` | `204` válido · `400` inválido · `409` já utilizado · `410` expirado |
| `POST /auth/password-resets` | `204` · mesmos erros de token acima |

- **Resposta neutra**: a solicitação responde igual para conta existente e inexistente, e o envio do e-mail acontece fora do request — se fosse aguardado, o tempo de resposta delataria quais contas existem.
- **Token**: 256 bits aleatórios; o banco guarda apenas o SHA-256. O valor em claro existe só no link do e-mail e nunca é logado.
- **Um link por vez**: um pedido novo invalida o anterior (o hash é limpo, mas a linha é preservada — ela é o histórico que alimenta o limite por e-mail).
- **Limite por e-mail** (`PASSWORD_RESET_MAX_PER_HOUR`, default 3): é a defesa real deste fluxo, e não o limite por IP. As rotas de recuperação ficam **fora** do `AUTH_RATE_LIMIT_MAX` de propósito: atrás do BFF, um limite de 10/min por IP bloquearia usuários legítimos uns pelos outros sem proteger ninguém. Tentativas para e-mails sem conta contam no mesmo balde, para o `429` também não revelar quais existem.
- **Sessões**: a redefinição incrementa `User.sessionVersion` e limpa o refresh token. O `JwtAuthGuard` compara a versão do token com a do banco em toda request autenticada, então o access token roubado morre no instante da redefinição em vez de sobreviver até expirar. A troca voluntária de senha (`/auth/change-password`) faz o mesmo por padrão, mantendo válida apenas a sessão que trocou; com `revokeOtherSessions: false` as outras sessões permanecem. Erros de senha atual são limitados a 5 em 15 minutos por usuário (`429 PASSWORD_CHANGE_LOCKED`), e a redefinição por e-mail destrava. Desativar a conta, mudar o papel ou trocar a congregação dela (`DELETE` e `PATCH /users/:id`, e a remoção do assistente) também encerra todas as sessões da conta na hora, e o token antigo recebe `401`. `GET /auth/password-change-context` alimenta a tela com última alteração, outros dispositivos e tentativas restantes.
- **Envio**: boundary `EmailSender` em `src/common/email/`. Em `development` e `test` nada é enviado — o `LogEmailSender` registra a mensagem, e **o link de recuperação sai no log da aplicação**, que é como se testa o fluxo localmente. Fora disso, `ResendEmailSender` fala com a API HTTP do Resend, com timeout de 10s e registrando o `messageId` devolvido (é por ele que se rastreia uma entrega no painel do Resend).

### Autocadastro de circuito

Dois endpoints públicos. É o único caminho pelo qual um circuito nasce sem ninguém já estar dentro do sistema.

| Endpoint | Resposta |
|----------|----------|
| `POST /auth/circuit-signups` | `202` rascunho guardado e código enviado · `409` conflito de unicidade · `422` código repetido na própria lista · `429` acima do limite |
| `POST /auth/circuit-signups/confirmations` | `201` com sessão autenticada · `400` código inválido · `409` já confirmado · `410` expirado ou tentativas esgotadas |

- **Nada é criado até a confirmação.** O primeiro endpoint valida o cadastro inteiro e grava **uma linha** em `circuit_signup_requests`, com a senha já em Argon2 e o SHA-256 do código. Circuito, congregações e usuário coordenador nascem juntos, numa transação, só quando o código é digitado. Abandonar o fluxo não deixa circuito meio-criado nem código de circuito reservado — deixa um rascunho que expira em 30 minutos e é purgado.
- **A senha não volta pelo cliente.** Ela é hasheada no primeiro passo e nunca mais trafega; a confirmação manda apenas e-mail e código. Era a alternativa descartada: guardar o payload no navegador entre as etapas.
- **Código vinculado ao e-mail.** O hash é de `email:code`, não só do código — seis dígitos dariam 10^6 hashes pré-computáveis, uma tabela que cabe num pen drive. A comparação é de tempo constante.
- **Teto de tentativas** (5 por rascunho): o limite por e-mail cobre o envio, não o chute. Esgotadas as tentativas, o rascunho morre e responde `410`, como expirado — porque é o que ele virou.
- **Limite por e-mail** (`CIRCUIT_SIGNUP_MAX_PER_HOUR`, default 5), contado dentro da transação com `pg_advisory_xact_lock`, pelo mesmo motivo da recuperação de senha. Tentativas recusadas por conflito também geram linha e contam no balde — se só as aceitas contassem, sondar e-mails sairia de graça. **Ressalva conhecida:** o limite é por e-mail, então protege o dono do endereço de uma enxurrada de códigos, mas não impede sondar um e-mail diferente a cada tentativa. O `409` de e-mail duplicado é um oráculo de enumeração assumido: toda tela de cadastro precisa dizer que o e-mail já está em uso.
- **Aceite dos termos (SUC-85).** O corpo aceita `termsVersion`, a data da página `/termos` em `AAAA-MM-DD` (`2026-10-25`). Presente, o coordenador nasce com `termsAcceptedAt` (o momento da solicitação, que fica no rascunho, não o da confirmação por código) e `termsVersion`; ausente, nasce sem aceite. É opcional por enquanto, para o front em produção continuar funcionando entre os dois deploys, e vira obrigatório em card próprio. Não se guarda IP nem user-agent. Valor fora do formato responde `400`. O aceite de convite (`POST /invitations/:token/acceptances`) recebe o mesmo campo e grava do mesmo jeito.
- **Circuito tem um único identificador público.** O cliente envia `circuit.name` com o valor exibido ao usuário, por exemplo `SP-17`. O antigo `circuit.code` não é mais aceito: o `ValidationPipe` global o recusa como campo desconhecido. A coluna legada `circuits.code` foi removida (SUC-60).
- **Conflito aponta os campos.** O corpo do `409`/`422` carrega `fields` com **todos** os conflitos de uma vez (`coordinator.email`, `circuit.name`, `congregations.N.code`), e `field` apontando o primeiro para quem só sabe ler um. Reportar um conflito por vez obrigava um envio por problema descoberto, e cada envio gasta uma ficha do limite por e-mail — quem tivesse quatro conflitos ficava sem orçamento antes de corrigir tudo. A unicidade é checada duas vezes: ao guardar o rascunho, para o erro chegar cedo, e na consolidação, porque entre uma e outra passam 30 minutos.
- **O payload é descartado na consolidação.** Depois que os dados viram `users`, `circuits` e `congregations`, mantê-los no rascunho guardaria nome, e-mail, telefone e hash de senha por mais 7 dias sem motivo. O `codeHash` fica, porque é por ele que o duplo clique reencontra o rascunho usado e recebe `409` em vez de `400`.
- **Duplo clique não cria dois circuitos:** o rascunho é marcado como usado dentro da mesma transação que cria tudo, então a segunda chamada não encontra rascunho pendente e recebe `409`.
- **Reenviar é a mesma chamada** do envio inicial: o rascunho novo aposenta o anterior, porque a confirmação olha sempre o mais recente com código emitido.

### Envio de e-mail (Resend)

O domínio de envio é **`mail.suoac.com`** — subdomínio dedicado, para a reputação do e-mail transacional não se misturar com a do domínio principal, conforme recomendação do próprio Resend. O DNS fica no Cloudflare (zona `suoac.com`).

**Cuidado ao criar os registros:** os `CNAME` do Resend precisam ficar em **DNS-only** (nuvem cinza) no Cloudflare. Atrás do proxy laranja, a verificação do domínio nunca conclui.

Para provar a entrega ponta a ponta sem depender de alguém pedir recuperação de senha:

```bash
# Usa o adaptador real do Resend e o mesmo template do fluxo, com um token falso
NODE_ENV=staging npm run email:test -- destino@example.com
```

O script falha cedo e com mensagem clara se `RESEND_API_KEY`, `EMAIL_FROM` ou `FRONTEND_URL` estiverem ausentes. Se o e-mail for aceito e não chegar, a aba **Emails** do painel do Resend mostra o que aconteceu com aquele `messageId`.

## ⏱ Jobs Agendados (Ciclo de Vida do Evento)

O backend roda um cron interno (`@nestjs/schedule`, `ScheduleModule.forRoot()` no `AppModule`) que aplica de hora em hora as transições automáticas de status dos eventos — implementado em `src/events/event-lifecycle.service.ts`:

| Transição | Quando |
|-----------|--------|
| `OPEN → CLOSED` | O prazo de inscrição (`registrationDeadline`) expirou |
| `OPEN`/`CLOSED` → `FINISHED` | Já é o dia seguinte ao último dia programado do evento (`EventDay.date`), no fuso `America/Sao_Paulo` |

- As transições usam `updateMany` com o status atual no `where`, portanto são idempotentes e seguras com múltiplas instâncias da aplicação.
- Cada mudança gera um registro em `audit_logs` com `userId = null` e `actor = { type: "SYSTEM", job: "event-lifecycle" }`.
- Eventos em `DRAFT` e `CANCELLED` nunca são tocados pelo job.
- **Efeito colateral relevante:** inscrições, pagamentos e finalização de lista por congregação exigem o evento em `OPEN`. Após o encerramento automático, esses lançamentos passam a ser recusados (`422`).

Há um segundo job, diário às 4h (`password-reset-purge`, em `src/auth/password-reset.service.ts`): apaga solicitações de recuperação de senha com mais de 7 dias. Elas só têm valor dentro da janela do limite por e-mail; depois disso são apenas endereços guardados sem motivo.

Há ainda um terceiro job, diário às 3h no fuso `America/Sao_Paulo` (`event-retention-purge`, em `src/events/event-retention.service.ts`, SUC-78): remove fisicamente eventos `FINISHED` cujo último dia passou há mais de 2 anos e eventos `CANCELLED` cancelados há mais de 2 anos (`cancelledAt`, ou `updatedAt` nos legados sem `cancelledAt`). A remoção dispara `onDelete: Cascade` para dias, ônibus, inscrições, pagamentos, despesas e status de lista, mantendo intactos os cadastros de passageiros (`passengers`) e usuários (`users`), conforme a política de privacidade (SUC-45). Cada remoção gera um registro `DELETE` de sistema (`job: "event-retention-purge"`) sem dados pessoais em `audit_logs`.

O quarto job, diário às 3h30 no mesmo fuso (`audit-log-purge`, em `src/audit-log/audit-retention.service.ts`, SUC-184), apaga em lotes de 1000 os registros de `audit_logs` com mais de 2 anos e loga só a quantidade.

### Valores pessoais nos registros antigos de auditoria

Até o SUC-184, `audit_logs` guardava também nome, celular, e-mail e observações. O script abaixo troca esses valores por `[REDACTED]` e mantém quem fez, o que fez, quando e os nomes dos campos. Ele nunca roda sozinho, e a remoção não tem volta.

```bash
npx ts-node scripts/remove-audit-personal-data.ts                                  # só conta
npx ts-node scripts/remove-audit-personal-data.ts --apply --confirm=development    # grava, em lotes
```

O ambiente vem do `NODE_ENV`, e `--confirm` precisa repeti-lo. Pode ser executado de novo: registro já limpo não é tocado.

## 📦 Estrutura do Projeto e Padrões Adotados

### Prisma 7 (Mudanças de Arquitetura)
Este projeto utiliza o Prisma v7, que introduziu mudanças significativas:
- **Client Gerado Localmente**: O Prisma Client não é mais gerado na pasta `node_modules`. Ele é gerado dentro de `src/generated/prisma`. **Não modifique arquivos nesta pasta**. Eles são ignorados pelo Git (`.gitignore`) e pelo ESLint/Prettier.
- **Prisma Config**: As configurações de runtime estão no arquivo `prisma.config.ts`. A string de conexão foi removida do `schema.prisma`. O carregamento de variáveis é determinístico: `NODE_ENV` → arquivo `.env` correspondente.
- **Driver Adapters**: Utilizamos o pacote `@prisma/adapter-pg` acoplado ao `pg` nativo. A conexão com o banco é instanciada no `PrismaService` via *composition*.

### Lint e Formatação
O projeto adota regras de tipagem muito rigorosas para evitar *technical debt*:
- **Prettier**: Responsável exclusivo pela formatação (`printWidth: 120`, `singleQuote: true`).
- **ESLint (Flat Config)**: Responsável pela qualidade e *Type Safety*. O uso de `any` explícito gera **erros** (`@typescript-eslint/no-explicit-any: error`). Regras estritas de *async/await* e *floating promises* estão ativadas.
- **TypeScript**: `strict: true` ativado no `tsconfig.json`, além de validações para variáveis locais e parâmetros não utilizados.

Para verificar ou corrigir problemas localmente (requer Node na máquina host):
```bash
# Formatar o código
npm run format

# Rodar o Lint
npm run lint

# Rodar a verificação completa (typecheck + lint + testes + formatação)
npm run check

# Checar os tipos TypeScript (sem compilar)
npm run typecheck

# Tentar corrigir erros de Lint automaticamente
npm run lint:fix
```

### Testes E2E

A suíte E2E exercita fluxos críticos ponta a ponta contra um PostgreSQL 16 isolado (`docker-compose.test.yml`, porta `5433`, banco `suoac_test` em `tmpfs`) — sem tocar o banco de desenvolvimento e sem depender de `.env.test` local:

```bash
# Sobe o banco de teste, aplica migrations, roda todas as suítes com --runInBand e derruba o contêiner
npm run test:e2e

# Filtrar uma suíte específica
npm run test:e2e -- test/password-reset.e2e-spec.ts
```

No CI, a suíte roda no job `E2E Tests` (`.github/workflows/ci.yml`), em paralelo com `Quality Gate`, com o mesmo contêiner de `docker-compose.test.yml` usado localmente. A imagem do PostgreSQL vem de `scripts/pull-postgres.sh`, que tenta o ECR público e depois o Docker Hub, porque os dois limitam downloads anônimos.

### Configurações de Editor
Para manter consistência de estilo de código:
- O projeto possui um `.editorconfig`.
- Possui configurações locais para o VS Code em `.vscode/settings.json` (Format On Save habilitado com o Prettier como formatador padrão e ESLint Auto Fix).

## 📄 Licença

Este projeto é de uso restrito / UNLICENSED.
