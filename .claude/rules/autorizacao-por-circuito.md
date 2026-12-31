---
trigger: model_decision
description: Quando criar ou editar services (src/**/*.service.ts), guards (src/**/*.guard.ts), controllers (src/**/*.controller.ts) ou src/common/authorization/** (isolamento multi-tenant por circuito e permissão por papel)
paths:
  - "src/**/*.service.ts"
  - "src/**/*.guard.ts"
  - "src/**/*.controller.ts"
  - "src/common/authorization/**"
---

# Autorizacao por circuito e por papel

Toda rota de escrita responde a **três perguntas**, e uma não substitui a outra:

1. O recurso é do **mesmo circuito** de quem chama? → `checkCircuitOwnership()`
2. Para papel de congregação, é da **mesma congregação**? → `checkCongregationPermission()`
3. **Este papel pode fazer isto?** → `@Roles(...)` no controller **e** a conferência no service

As duas primeiras dizem de quem é o dado. Só a terceira diz o que a pessoa pode fazer com ele.

### Papel: controller e service

- **Declare a política em toda rota:** `@Roles(...)`, `@AnyRole()` ou `@Public()`. Sem ela, o `RolesGuard`
  responde `403` a todos e o teste de política falha. Rota aberta aos quatro papéis é decisão, com motivo
  no PR, e não um jeito de fazer o teste passar.
- **Repita a conferência no service** (`src/common/authorization/role-policy.util.ts`), antes de ler ou
  gravar: `checkCircuitRole(user, 'alterar o circuito')`. O service também é chamado fora daquela
  rota, e o decorator pode se perder numa refatoração.
- **Não trate `checkCircuitOwnership` como permissão.** Os quatro papéis são do mesmo circuito e passam
  por ele.

```typescript
// Correto — papel no controller e no service, e depois o dono do recurso
@Patch(':id')
@Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
async update(...) { return this.circuitsService.update(id, dto, user); }

async update(id: string, dto: UpdateCircuitDto, user: JwtPayload): Promise<CircuitResponse> {
  checkCircuitRole(user, 'alterar o circuito');
  const existing = await this.findOne(id, user); // aqui dentro, checkCircuitOwnership
  // ...
}

// Errado — confere só de quem é o dado: falta dizer quais papéis podem alterar
@Patch(':id')
async update(...) { return this.circuitsService.update(id, dto, user); }
```

### Hierarquia entre contas

- `CIRCUIT_COORDINATOR` administra todas as contas do circuito. `CIRCUIT_ASSISTANT` administra todas,
  **menos** a de `CIRCUIT_COORDINATOR`. Papéis de congregação não administram contas por estas rotas.
- **Não aceite `role`, senha, `isActive` nem outro dado da conta de outra pessoa sem conferir a
  hierarquia** com `checkCanManageRole(user, role)`: sobre o papel que o alvo **tem** e sobre o que ele
  **receberia**. Criar ou promover alguém a um papel é administrar aquele papel.
- **Ninguém altera o próprio papel, troca a própria senha nem desativa a própria conta pelas rotas de
  administração.** `/users/me` aceita só nome e celular, e a própria senha muda em
  `/auth/change-password`, que exige a atual.
- **Consultar conta de outra pessoa também é do circuito:** nome e e-mail são dados pessoais. A lista e a
  consulta por id têm a mesma restrição; cada um vê a própria conta em `/users/me`.
- **Leia o papel do alvo e grave na mesma transação, com a conta travada** (`lockUser`; se o
  e-mail muda, antes dele `lockUsersInOrder` com o alvo e quem age). Fora dela, o papel pode mudar entre a
  conferência e a escrita.
- **Mudar `users.role` muda `user_congregations.role`** de todos os vínculos da conta, na mesma
  transação: a equipe da congregação também é lida pelo vínculo.

## Isolamento por circuito

O isolamento multi-tenant acontece em duas camadas complementares.

### Guard Global (`CircuitOwnershipGuard`)
- Registrado como `APP_GUARD` global (após `JwtAuthGuard` e `RolesGuard`)
- Intercepta rotas com `:circuitId` no path e compara com `user.circuitId` do JWT
- Divergência → `403 Forbidden` imediato (antes de atingir o controller)
- Escopo limitado: **nao** valida `congregationId`, `eventId`, `passengerId` ou filtros em query/body. Essa validacao pertence ao service, depois de carregar o recurso ou validar a relacao no banco.

### Utility Functions (`src/common/authorization/circuit-ownership.util.ts`)
- **`checkCircuitOwnership(user: JwtPayload, resourceCircuitId: string)`** — lança `ForbiddenException` se `user.circuitId !== resourceCircuitId`. Usar em todos os services para endpoints diretos por ID (ex: `/events/:id`, `/passengers/:id`).
- **`isCircuitRole(role: string): boolean`** — retorna `true` para `CIRCUIT_COORDINATOR` ou `CIRCUIT_ASSISTANT`. Usar para distinguir roles de circuito vs. roles de congregação.
- **`checkCongregationPermission(user: JwtPayload, resourceCongregationId: string, context?)`** — para roles de congregação, lança `ForbiddenException` se `user.congregationId !== resourceCongregationId`. Roles de circuito passam sempre.

### Assinatura Padrão de Services
Todos os methods de service que operam sobre recursos protegidos **DEVEM** receber `user: JwtPayload` como parâmetro (não strings individuais como `circuitId` ou `role`):
```typescript
// Correto — recebe o JwtPayload completo
async findOne(id: string, user: JwtPayload): Promise<EventResponse> {
  const event = await this.prisma.client.event.findUnique({ where: { id } });
  if (!event) throw new NotFoundException('Evento não encontrado');
  checkCircuitOwnership(user, event.circuitId);
  return event;
}

// Errado — parâmetros individuais
async findOne(id: string, userCircuitId?: string): Promise<EventResponse> { ... }
```

### Assinatura Padrão de Controllers
Controllers **DEVEM** usar `@CurrentUser() user: JwtPayload` e repassar o objeto completo ao service:
```typescript
// Correto — um único decorator, repassa JwtPayload
@Get(':id')
async findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload): Promise<EventResponse> {
  return this.eventsService.findOne(id, user);
}

// Errado — múltiplos decorators para extrair campos individuais
async findOne(@Param('id') id: string, @CurrentUser('circuitId') circuitId: string, @CurrentUser('role') role: string) { ... }
```

### Regras
- **Nunca compare `circuitId` manualmente** — use `checkCircuitOwnership()` para consistência
- **Nunca passe strings individuais** (`userCircuitId`, `role`) — passe `user: JwtPayload` completo
- **`create` não é exceção** — o guard valida o `:circuitId` da rota, mas não o papel. O service que cria também recebe `user: JwtPayload` e confere o papel; `@CurrentUser('sub')` sozinho não permite isso
- **Filtros por recurso filho devem ser amarrados ao recurso pai:** se uma rota de circuito aceita `congregationId`, `eventId` ou outro ID em query/body, a query deve garantir pertencimento ao `circuitId` do path (ex: `where: { id: congregationId, circuitId }`) ou chamar um helper dedicado antes de listar dados.
- **Endpoints diretos por ID devem carregar o recurso antes de autorizar:** em rotas como `/passengers/:id`, `/events/:id` e `/event-passengers/:id`, busque o registro com seus relacionamentos mínimos, depois aplique `checkCircuitOwnership()` e, quando aplicavel, `checkCongregationPermission()`.
- **Roles de congregacao exigem `congregationId` valido:** antes de filtrar por congregacao do usuario, verifique explicitamente se `user.congregationId` nao e `null`. Nao use non-null assertion (`user.congregationId!`) como mecanismo de autorizacao.
- **Teste toda rota de escrita com os quatro papéis**, incluindo os que devem receber `403`, e confira que nada mudou no banco. Teste feito só com o papel que tem acesso passa mesmo quando a restrição não existe.
- **Inclua a rota nova na matriz de papel e isolamento, no mesmo PR** (`test/access-matrix/routes.ts`): os quatro papéis, cada id do caminho com recurso de outro circuito e de outra congregação, e cada id do corpo ou da consulta com dono errado. Ver `testes.md`.
- **Testes de isolamento sao obrigatorios:** toda rota que mistura `:circuitId` com filtros opcionais por congregacao/evento/passageiro deve ter teste negando recurso de outro circuito e teste negando role de congregacao sem permissao.

---
