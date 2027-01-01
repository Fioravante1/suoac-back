---
trigger: model_decision
description: Quando criar ou editar logs estruturados (Pino) em services (src/**/*.service.ts), src/common/logger/** ou src/main.ts
paths:
  - "src/**/*.service.ts"
  - "src/common/logger/**"
  - "src/main.ts"
---

# Logging (Pino)

O projeto utiliza **Pino** via `nestjs-pino` para logging estruturado, integrado nativamente com Fastify.

### Configuração

- **Arquivo central:** `src/common/logger/logger.config.ts` — exporta `getLoggerConfig()` com toda a configuração do `pino-http`.
- **`AppModule`:** Importa `LoggerModule.forRoot(getLoggerConfig())`.
- **`main.ts`:** Usa `bufferLogs: true` e `app.useLogger(app.get(Logger))` para substituir o logger padrão do NestJS.

### Níveis de Log

Controlado pela variável de ambiente `LOG_LEVEL`. Valores possíveis (Pino): `fatal`, `error`, `warn`, `info`, `debug`, `trace`.

| Ambiente | Nível padrão | Formato |
|----------|-------------|---------|
| Dev | `debug` | `pino-pretty` (colorido, single-line) |
| Prod | `info` | JSON puro (stdout) |

### Redaction (Dados Sensíveis)

Os seguintes caminhos são automaticamente censurados como `[REDACTED]` nos logs (top-level e nested):

- `req.headers.authorization`, `req.headers.cookie`
- `password`, `passwordHash`, `token`, `pepper`, `secret` (top-level)
- `*.password`, `*.passwordHash`, `*.token`, `*.pepper`, `*.secret` (nested)
- `rg`, `cpf` (top-level)
- `*.rg`, `*.cpf` (nested)

**A redaction do Pino só alcança propriedade de objeto.** Texto dentro da URL, da mensagem ou da pilha de um erro
passa inteiro por ela. O que cobre esse texto está em `src/common/logger/log-redaction.util.ts`:

- `redactRequestUrl()`: a URL é gravada **sem a query string**, onde as buscas levam nome e RG, e com `[REDACTED]`
  no lugar do token de `/invitations/:token`.
- `redactLogLine()`: última barreira, sobre a linha já serializada. Mascara e-mail e token de convite que venham em
  mensagem ou erro de terceiros (Prisma, provedor de e-mail). **Não** cobre nome, telefone nem RG, e não autoriza
  escrever o dado na mensagem.

### Request ID (Correlation)

Cada request recebe um ID único (`X-Request-ID` do header ou `crypto.randomUUID()`) disponível em todos os logs daquele request.

### Regras

- **Registre ids, nunca e-mail, telefone, nome de pessoa, RG ou token.** Com usuário, `userId`; com linha gravada, o id dela
  (`requestId`, `invitationId`).
- **Sem usuário nem id, use `LoginThrottleService.logKeyFor(email)`**: um HMAC curto com chave derivada do
  `PASSWORD_PEPPER`. Hash simples de e-mail não serve, porque se confere por tentativa.
- **Não suponha que a redaction do Pino alcança texto dentro da URL ou da mensagem.** Rota nova com dado sensível no
  caminho não pode existir (ver `api-rest.md`).

```ts
// Errado: o e-mail vai inteiro na mensagem
this.logger.warn(`Limite atingido — email="${email}"`);

// Correto
this.logger.warn(`Limite atingido — chave=${this.loginThrottle.logKeyFor(email)}`);
```

- **Nunca use `console.log`**: Sempre use o logger do NestJS (`Logger` de `@nestjs/common`) ou `PinoLogger` de `nestjs-pino`.
- **Não logar dados sensíveis**: A redaction cuida dos caminhos configurados, mas evite logar payloads completos de request/response.

---

## Logging estrategico nos services

Adicione logs nos services usando `Logger` do `@nestjs/common` (`private readonly logger = new Logger(NomeService.name)`). Siga as regras de nível:
- `debug` — Leituras/listagens (parâmetros de paginação, filtros aplicados). Alto volume, útil apenas em debugging.
- `log` (info) — Mutações bem-sucedidas (create, update, soft-delete). Inclua o ID do recurso criado/alterado.
- `warn` — Violações de regra de negócio: not-found (404), conflitos de unicidade (409), operações destrutivas (hard-delete).
- `error` — Falhas inesperadas (erros de infra, exceções não tratadas).
- **Não logar em controllers** — são anêmicos; o `pino-http` já cobre request/response automaticamente.
- **Não logar payloads completos** — apenas IDs e metadados relevantes (code, circuitId, nome de circuito ou de congregação; nunca nome de pessoa). A redaction do Pino cuida de campos sensíveis.
- **Nunca usar `console.log`** — sempre `this.logger.log()`, `this.logger.warn()`, etc.

### Auditoria não é log

Log diz o que o processo fez e some com o tempo. `audit_logs` diz quem mudou o quê, e fica 2 anos.

- **Fazer:** registrar a escrita sensível com `AuditRecorder.record(tx, …)`, na mesma transação, com ids, autor,
  ação e nomes dos campos alterados. Limpeza periódica loga só a quantidade.
- **Não fazer:** trocar o registro de auditoria por `logger.log`, engolir o erro dele num `catch` com log
  (nem na exportação: sem registro, o arquivo não sai), nem repetir no log o conteúdo de `details`.

As regras completas estão em `prisma-e-banco.md`, na seção de auditoria.
