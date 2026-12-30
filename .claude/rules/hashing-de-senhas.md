---
trigger: model_decision
description: Quando criar ou editar lógica de senhas e autenticação em src/common/hashing/**, src/auth/** ou src/users/** (Argon2id + pepper)
paths:
  - "src/common/hashing/**"
  - "src/auth/**"
  - "src/users/**"
---

# Hashing de senhas (Argon2 + pepper)

## Stack
- **Algoritmo**: Argon2id (RFC 9106, recomendado pela OWASP)
- **Biblioteca**: `argon2` (node-argon2) — bindings C nativos com suporte ao parametro `secret`
- **Pepper**: via parametro nativo `secret` do Argon2 (NAO via HMAC pre-hash)

### Configuracao (Parametros)
| Parametro | Valor | Justificativa |
|-----------|-------|---------------|
| `type` | `argon2id` | Hibrido: resistente a side-channel e GPU attacks |
| `memoryCost` | 65536 (64 MiB) | 3.4x acima do minimo OWASP (19 MiB) |
| `timeCost` | 3 | 3 iteracoes |
| `parallelism` | 1 | Previne DoS (cada request aloca memoryCost * p) |
| `hashLength` | 32 | 256-bit output |
| `salt` | Automatico | 16 bytes random por hash (gerenciado pelo argon2) |

### Arquitetura
- **Localizacao**: `src/common/hashing/` (cross-cutting, reutilizavel por auth, users, etc.)
- **HashingService**: Injectable via `HashingModule`, expoe `hash()`, `verify()`, `needsRehash()`
- **Pepper**: carregado de `PASSWORD_PEPPER` env var via `ConfigService`. Fail-fast se ausente.

### Regras
- **Nunca use bcrypt** — Argon2id e o padrao do projeto
- **Nunca implemente hashing fora do HashingService** — centralize toda logica de hashing
- **Nunca logue o pepper** — a redaction do Pino cobre `*.pepper` e `*.secret`
- **Nunca logue password hashes** — a redaction cobre `*.passwordHash`
- **Mock o HashingService nos testes** — apenas `hashing.service.spec.ts` roda argon2 real
- **Conferir senha exige limite por conta e por IP** — toda rota que chama `verify()` com senha digitada segue "Limite de tentativas" em `autenticacao-jwt.md`
- **Mesmo tempo com e sem conta** — sem conta, conta desativada ou sem senha, rode `verify()` contra o `DUMMY_PASSWORD_HASH`. Ao mudar `ARGON2_CONFIG`, gere o dummy de novo com os mesmos parametros, senao o tempo volta a diferir
- **Nao derive chave do pepper sem separar a finalidade** — outro uso (ex.: HMAC do e-mail em `LoginThrottleService`) passa por HKDF com rotulo proprio; nunca o pepper direto

### Refazer o hash no login (`needsRehash()`)

O login e o unico momento em que a senha em claro existe, entao e ali que o hash antigo e refeito.

- **Fazer:** so depois da senha certa; gravar condicionado ao hash lido; tratar a falha com log, sem impedir a entrada.
- **Nao fazer:** incrementar `sessionVersion`, apagar sessoes ou mudar `passwordChangedAt` — a senha e a mesma.
- **`needsRehash()` compara todos os parametros do `ARGON2_CONFIG`:** o que faltar cai no padrao da biblioteca (`parallelism` 4, nao 1), e todo login refaria o hash.

```ts
// Errado — desfaz uma senha trocada enquanto o hash era refeito
await prisma.user.update({ where: { id }, data: { passwordHash } });

// Correto — so grava se o hash ainda e o que foi conferido
await prisma.user.updateMany({ where: { id, passwordHash: currentHash }, data: { passwordHash } });
```

---
