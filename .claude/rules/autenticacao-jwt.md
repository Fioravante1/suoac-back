---
trigger: model_decision
description: Quando criar ou editar autenticação JWT, guards ou decorators em src/auth/** ou src/**/*.guard.ts
paths:
  - "src/auth/**"
  - "src/**/*.guard.ts"
---

# Autenticacao (JWT)

### Stack
- **Modulo**: `@nestjs/jwt` com guard customizado (`CanActivate`) — sem Passport
- **Tokens**: Access token (15min) + Refresh token (7d) com rotation
- **Sessão por dispositivo**: cada login cria uma linha em `Session` (hash SHA-256 do refresh em `Session.refreshTokenHash`, `extended`, `expiresAt`). O `sid` dela viaja no access e no refresh token. A coluna `users.refresh_token_hash`, do formato anterior, saiu no SUC-81

### Fluxo
1. `POST /auth/login` — conta a tentativa (`429 LOGIN_THROTTLED` durante a espera), valida email/senha, zera a contagem e retorna `{ accessToken, refreshToken, user }`
2. Requests autenticados enviam `Authorization: Bearer <accessToken>`
3. `POST /auth/refresh` — acha a `Session` pelo `sid`, valida o hash e rotaciona os tokens só dessa sessão. Refresh já trocado recebe `401`, e a sessão **continua aberta**, de propósito: duas abas que renovam juntas apresentam o mesmo token, e a que perde não pode derrubar a que venceu
4. `POST /auth/logout` — apaga só a `Session` do `sid` do access token (requer autenticacao)
5. Redefinir a senha por e-mail apaga todas as `Session` do usuário e incrementa `sessionVersion`. Trocar a senha (`POST /auth/change-password`) faz o mesmo por padrão; com `revokeOtherSessions: false` a versão não muda, só a sessão atual é reemitida e as outras seguem válidas. A troca limita erros de senha atual a 5 em 15 min por usuário (`429 PASSWORD_CHANGE_LOCKED`). Login limpa as vencidas e mantém no máximo 10 por usuário (as menos usadas caem)

### Guards Globais (ordem de execução)
1. **`JwtAuthGuard`** — Verifica Bearer token em TODAS as rotas.
   - Rotas publicas: decorar com `@Public()` para skip (ex: `/auth/login`, `/auth/refresh`)
2. **`RolesGuard`** — Aplica a política de acesso da rota (ver "Política de acesso da rota").
   - Rota sem política declarada responde `403` a todos. O papel é conferido de novo no service (ver `autorizacao-por-circuito.md`)
3. **`CircuitOwnershipGuard`** — Verifica ownership do circuito em rotas com `:circuitId` no path.
   - Ver `.claude/rules/autorizacao-por-circuito.md` para detalhes

### Regras Gerais de Guards
- **Guards sao a primeira barreira, nao a unica barreira:** guards validam autenticacao, role e parametros estruturais da rota. Services ainda **DEVEM** validar ownership do recurso real carregado do banco antes de retornar ou alterar dados.
- **Nao presuma que query/body foram validados pelo guard:** `CircuitOwnershipGuard` olha apenas `:circuitId` no path. Qualquer `circuitId`, `congregationId`, `eventId`, `passengerId` ou outro identificador vindo de query/body precisa ser validado no service contra o recurso pai correto.
- **Rotas com `:circuitId` continuam exigindo validacao no service:** o guard bloqueia circuitos divergentes no path, mas nao prova que filtros opcionais pertencem ao circuito. Ex: `GET /circuits/:circuitId/passengers?congregationId=...` deve validar que a congregacao filtrada pertence ao `circuitId`.
- **Roles de congregacao nunca podem cair em listagem de circuito inteiro:** se `!isCircuitRole(user.role)`, o service deve exigir `user.congregationId` presente e restringir a consulta a essa congregacao. Se `user.congregationId` for `null`, lancar `ForbiddenException`.
- **Use guards para politica HTTP transversal, nao para regra de negocio especifica:** regras dependentes de dados do banco (ex: evento pertence ao circuito, passageiro pertence a congregacao, pagamento pertence a inscricao) ficam no service/use case com queries explicitas e testes unitarios.
- **Toda nova regra de guard precisa de testes:** ao criar ou alterar um guard/decorator de autorizacao, adicione specs cobrindo allow/deny, rota publica quando aplicavel, ausencia de user no request e divergencia de ownership.

### Política de acesso da rota

Toda rota declara **uma** política, no método ou na classe. A do método vale mais que a da classe.

| Decorator | Quem entra |
| - | - |
| `@Public()` | qualquer um, sem sessão |
| `@Roles(...)` | só os papéis da lista |
| `@AnyRole()` | os quatro papéis, com sessão |

**Fazer**
- **Declarar `@Public`, `@Roles` ou `@AnyRole` em toda rota nova.** Sem isso o `npm run check` falha
  (`src/app.routes-access-policy.spec.ts`) e, em execução, a rota responde `403`.
- **Refletir o acesso efetivo.** Se o service recusa um papel sempre, o decorator também o deixa de fora.

**Não fazer**
- **Não usar `@AnyRole` para fazer o teste passar.** Ele é uma decisão de acesso, com motivo registrado no PR.
- **Não pôr `@Public()` na classe quando algum método exige sessão:** o `JwtAuthGuard` pularia a sessão nele.
- **Não registrar rota direto no Fastify:** ela não passa pelos guards nem aparece nos testes de política.

```ts
// Errado: não diz quem entra, e responde 403 a todos
@Get('events/:eventId/days')
async findByEvent(...) {}

// Correto: os quatro papéis veem os dias, e o service confere circuito e participação
@AnyRole()
@Get('events/:eventId/days')
async findByEvent(...) {}
```

### Decorators
- `@Public()`, `@Roles(...roles)` e `@AnyRole()` — política de acesso da rota
- `@CurrentUser()` — extrai `JwtPayload` do request (ex: `@CurrentUser('sub')` retorna userId)

### Mudança na conta encerra o acesso

O access token carrega papel, circuito e congregações, e o `RolesGuard` e os services decidem por ele. O
`JwtAuthGuard` confere `isActive` e `sessionVersion` no banco a cada requisição e responde `401`, sem `code`,
como no token vencido.

**Fazer**
- **Toda mudança em `isActive`, `role`, `circuitId`, `congregationId` ou senha incrementa `sessionVersion` e
  apaga as sessões da conta, na mesma transação.** Vale também para a retirada de um vínculo em
  `user_congregations`. Modelos: `UsersService.update` e `CongregationTeamService.removeAssistant`.
- **Comparar com o valor gravado:** repetir no corpo o papel ou a congregação atual não é mudança e não
  derruba ninguém.
- **Abrir sessão só por `AuthService.issueSession`:** ela trava a conta e confere `isActive` e `sessionVersion`
  de novo na transação que grava a sessão. Se a conta mudou enquanto a senha era conferida, responde `401`.
- **Testar que o token emitido antes da mudança recebe `401`**, que o refresh dele é recusado e que a sessão
  de outra conta segue valendo.

**Não fazer**
- **Não confiar que o papel e o vínculo do token ainda valem** depois de uma mudança na conta.
- **Não desativar usuário alterando só `isActive`.**

```ts
// Errado: a sessão continua gravada e o token emitido antes segue na versão atual
await tx.user.update({ where: { id }, data: { isActive: false } });

// Correto: versão e sessões mudam junto com a conta
await tx.user.update({ where: { id }, data: { isActive: false, sessionVersion: { increment: 1 } } });
await tx.session.deleteMany({ where: { userId: id } });
```

Não encerram as outras sessões: a troca voluntária de senha com `revokeOtherSessions: false`, em que a pessoa
escolhe manter os outros aparelhos; o novo hash da mesma senha no login; e o aceite de convite que só
**acrescenta** uma congregação, porque o token antigo fica com menos acesso, nunca com mais.

### Limite de tentativas

Vale para **toda rota que confere senha, código ou token**.

**Fazer**
- **Limitar por conta e por IP.** O limite por IP segura um endereço que insiste; o limite por conta segura
  erros contra a mesma pessoa vindos de vários endereços. Um não substitui o outro.
- **Contar pelo que a pessoa digitou** (o e-mail normalizado), antes de buscar a conta. E-mail sem cadastro e
  conta desativada contam igual e recebem o mesmo status, corpo e cabeçalhos, no mesmo ponto da sequência e
  com o mesmo trabalho (inclusive um Argon2 de mentira). Senão a resposta diz quem tem conta.
- **No login, usar espera crescente com teto curto** (`LoginThrottleService`), que zera com login certo,
  redefinição por e-mail ou um tempo sem erros. Os números ficam em `login-throttle.constants.ts`.
- **Usar a mesma contagem em toda rota pública que confere a senha da conta**, como o aceite de convite por
  quem já tem conta. Contagem separada daria novas tentativas contra a mesma senha.
- **Reservar a tentativa numa escrita atômica no banco antes de conferir a senha**, e apagar a contagem no
  acerto. Memória do processo se perde no reinício e não vale entre instâncias.
- **Responder `429` com `code` estável e `retryAfterSeconds`**; o `AllExceptionsFilter` põe o `Retry-After`.
- **Guardar o identificador só como HMAC**, com chave derivada para esse fim, e apagar o que venceu num job.

**Não fazer**
- **Não contar só com o limite por IP.**
- **Não criar bloqueio fixo ou longo no login:** quem sabe o e-mail de alguém travaria a conta dessa pessoa.
  Pelo mesmo motivo, tentativa feita durante a espera não a prolonga.
- **Não conferir a senha durante a espera.** Aceitar a certa anularia a contenção, e recusá-la depois de
  conferir abriria uma diferença de tempo.
- **Não segurar transação ou trava do banco enquanto o Argon2 roda no login:** a rota é pública, e as
  tentativas simultâneas ocupariam o pool de conexões.

```ts
// Errado — só conta quem tem conta, e conta depois de conferir
const user = await this.usersService.findByEmailForAuth(dto.email);
if (user && !(await this.hashingService.verify(user.passwordHash, dto.password))) {
  await this.countFailure(user.id);
}

// Correto — a tentativa é reservada pelo e-mail digitado; só o acerto a apaga
await this.loginThrottle.registerAttempt(dto.email);
const user = await this.usersService.findByEmailForAuth(dto.email);
// ...confere a senha (ou o hash de mentira) e recusa com o mesmo 401
await this.loginThrottle.clear(dto.email);
```

A troca voluntária de senha usa outra regra (5 erros em 15 min, `PasswordChangeAttempt`) porque exige sessão:
ali um estranho não consegue travar a conta de ninguém.

### Env Vars
- `JWT_SECRET` — chave para assinar access tokens (fail-fast se ausente)
- `JWT_REFRESH_SECRET` — chave para assinar refresh tokens (fail-fast se ausente)
- `JWT_EXPIRATION` — tempo de vida do access token em segundos (default: 900)
- `JWT_REFRESH_EXPIRATION` — tempo de vida do refresh token em segundos (default: 604800)
- `JWT_EXTENDED_REFRESH_EXPIRATION` — refresh token da sessão "manter conectado" (`rememberMe`), em segundos (default: 2592000, 30 dias)

### Regras
- **Nunca use Passport** — o projeto usa guards nativos do NestJS com Fastify
- **Novas rotas sao protegidas por default** — so adicione `@Public()` quando necessario
- **Mensagens de erro genericas** — nunca revele se o e-mail existe, nem pela mensagem, nem pelo status, nem pelo tempo (ver "Limite de tentativas")
- **Redaction** — `accessToken`, `refreshToken`, `refreshTokenHash` sao censurados nos logs do Pino

---
