---
trigger: model_decision
description: Quando criar ou editar schemas, migrations ou queries do Prisma em prisma/**, src/prisma/**, prisma.config.ts, scripts/**, Dockerfile ou src/generated/**
paths:
  - "prisma/**"
  - "src/prisma/**"
  - "prisma.config.ts"
  - "scripts/**"
  - "Dockerfile"
  - "src/generated/**"
---

# Prisma 7 e banco de dados

### Adapter Boundary (Restrição de Tipagem)
O Prisma v7 gera os tipos do cliente com a anotação `@ts-nocheck`, o que polui a inferência de tipos em `strict mode`.
- **Regra:** *NUNCA* exporte o tipo `PrismaClient` (classe) instanciado. O `PrismaService` deve atuar como uma barreira arquitetural.
- Exponha os tipos reais usando a interface exportada (`type PrismaClientType`) do client gerado (`src/generated/prisma/client.ts`).
- Modificações no `schema.prisma` exigem rodar `npx prisma generate` em seguida.
- **`importFileExtension = ""` no generator é obrigatório:** sem essa opção o Prisma infere a extensão dos imports a partir do `moduleResolution` do `tsconfig.json` e, sob `nodenext`, gera `import ... from "./internal/class.js"`. O `jest-resolve` (CommonJS) não resolve esse caminho e **todas** as suítes que tocam o `PrismaService` quebram com `Cannot find module './internal/class.js'`. Como `src/generated/` não é versionado, isso só aparece no CI (que roda `npx prisma generate` do zero) — nunca em uma máquina com o client já gerado.

### Queries
- O Prisma deve ser acessado **exclusivamente** pelo `PrismaService`.
- Evite passar o objeto do Prisma diretamente para funções privadas. Mantenha as consultas encapsuladas no service de repositório da respectiva entidade.

### prisma.config.ts (Carregamento de Ambiente)
- O `prisma.config.ts` carrega variáveis de ambiente de forma **determinística** via `envFileMap`:
  - `development` (default) → `.env`
  - `test` → `.env.test`
  - `staging` → `.env.staging`
  - `production` → `.env.production`
- **Fail-fast:** Lança erro se `NODE_ENV` for inválido ou se `DATABASE_URL` não estiver definida.

### Migrations no deploy (expand-and-contract)

O deploy aplica as migrations pendentes **automaticamente**. O `Dockerfile` sobe o container por
`scripts/docker-entrypoint.sh`, que roda `npx prisma migrate deploy` antes de iniciar a API. O Coolify faz
rolling update: o container novo migra e sobe enquanto o antigo continua servindo, e só recebe tráfego
depois de passar no healthcheck. Se a migration falhar, o processo sai antes de a API escutar, o
healthcheck não passa e o Coolify mantém a versão anterior no ar.

**Isso muda como se escreve migration, e é a regra mais importante desta seção:** a migration roda
enquanto a versão **antiga** da aplicação ainda está no ar. Toda migration precisa ser compatível com o
código anterior, não só com o novo.

- **Mudança aditiva** (coluna nova nullable ou com default, tabela nova, índice novo) pode ir num único
  deploy. O código antigo ignora o que não conhece.
- **Mudança destrutiva ou incompatível** — remover coluna, renomear, trocar tipo, tornar `NOT NULL` uma
  coluna existente — **não pode** ir num único deploy. Divida em dois:
  1. **expand:** adiciona o novo formato (nullable, com default), e o código novo passa a escrever nos
     dois lugares;
  2. **contract:** num deploy posterior, já com todas as instâncias no código novo, remove o antigo.
- Renomear coluna é sempre dois deploys. `ALTER TABLE ... RENAME` quebra o código antigo no instante em
  que roda.

Outras regras:

- **Migration roda uma vez por container, nunca a cada boot.** O `docker-entrypoint.sh` grava uma marca
  no disco do container depois do `migrate deploy`, e o reinício do mesmo container (crash, reboot da
  VPS) pula a migration. Sem a marca, depois de um deploy que falhou numa migration, o banco fica com
  ela registrada como falha, o `migrate deploy` recusa com P3009 e o container que está no ar não volta
  de um reinício. Um deploy sempre cria container novo, sem a marca.
- **O container roda como `node`, sem root.** A marca fica em `/app/.state`, a única pasta de `/app` em que
  esse usuário escreve, criada no `Dockerfile`. Não faça o entrypoint nem a API gravar em outro lugar de
  `/app`, não volte para root para resolver permissão e não mova a marca para `/tmp`, que pode ser apagado
  no reinício.
- **A imagem leva só o que a execução usa.** O `prisma` e o `dotenv` ficam em `dependencies` porque a
  migration roda no container; movê-los para `devDependencies` quebra o deploy. Ferramenta nova de build,
  teste ou seed vai em `devDependencies` e não é copiada para o estágio final.
- **Mudou `Dockerfile`, `.dockerignore`, entrypoint ou `dependencies`, rode `npm run test:image`.** Ele constrói a
  imagem e confere usuário, migrations, `/health` e `/ready`. Os outros testes não passam pela imagem.
- **Migration nunca entra no código da aplicação** (`main.ts`, `onModuleInit`): ali ela rodaria a cada
  boot, com o problema acima.
- **Não use o pre-deployment command do Coolify para migration.** Ele roda com `docker exec` no container
  **antigo**, que tem a pasta de migrations da versão anterior, e é pulado quando não há container no ar.
- Com mais de uma instância subindo ao mesmo tempo, o Prisma serializa o `migrate deploy` por advisory
  lock no Postgres: a segunda execução espera (até 10 s) e encontra tudo aplicado.
- **`migrate deploy` em ambiente remoto, nunca `migrate dev`.** O segundo cria migration, usa shadow
  database e pode resetar o banco.
- **Migrations usam `DIRECT_URL`**, a conexão direta do Neon — não o pooler. O `prisma.config.ts` já
  resolve isso (`DIRECT_URL ?? DATABASE_URL`); o pooler em modo transação atrapalha DDL e lock de
  migration.
- Os scripts `npm run db:migrate:staging` e `:prod` continuam existindo para situação excepcional
  (aplicar antes do merge, reparar estado). O caminho normal é o deploy.

**Duas defesas contra migration pendurada**, porque deploy travado é pior que deploy falho — ninguém é
avisado:

1. **`lock_timeout` de 15s na sessão de migration** (`prisma.config.ts`). A causa comum de travamento não
   é a migration ser lenta: é esperar um lock que outra transação segura, e essa espera é indefinida por
   padrão. Com o limite, a migration falha com `canceling statement due to lock timeout`, o deploy aborta
   e a versão anterior segue servindo. Vale só para o CLI do Prisma; o runtime monta a própria conexão em
   `PrismaService`.
2. **Janela do healthcheck do Coolify**, de cerca de 600 s (start period de 15 s mais 60 tentativas a cada
   10 s), como teto do tempo total — cobre o que o `lock_timeout` não pega: migration realmente longa,
   rede ruim, provedor lento. A configuração vive em cada app do Coolify, não no repositório. Passado o
   teto, o Coolify descarta o container novo e a versão anterior segue servindo; se a migration foi
   interrompida no meio, ela fica registrada como falha e exige `prisma migrate resolve` antes do próximo
   deploy.

`statement_timeout` **não** é definido de propósito: ele mataria no meio uma migration legitimamente
longa, como criação de índice grande ou backfill. O teto de tempo é da janela do healthcheck, não de um
limite por statement.

### Auditoria e prazo de retenção

`audit_logs` é gravada só pelo `AuditRecorder` (`src/audit-log/audit-recorder.service.ts`). O que vai para
`details` está em `src/audit-log/audit-fields.ts`, campo a campo: coluna nova no schema não compila enquanto
não for classificada. O `test/audit-transaction.e2e-spec.ts` confere toda rota de escrita da matriz de acesso.

**Fazer**

- Registrar toda escrita sensível com `await this.auditRecorder.record(tx, …)` (ou `recordMany`), dentro da
  mesma transação da escrita. Se um dos dois falhar, nenhum fica.
- Gravar o id do recurso, o autor, a ação e os nomes dos campos alterados. Passe o registro de antes e o de
  depois: o recorder monta `changedFields` e descarta o valor pessoal.
- Informar o autor: `userId` de quem está autenticado. Sem conta, `userId: null` com `actor`: `SYSTEM` para
  job, `INVITEE` para quem age pelo link do convite.
- Registrar todo arquivo exportado com `await this.auditRecorder.recordExport(…)`, depois de gerá-lo e antes de
  devolvê-lo. Se o registro falhar, a rota responde `500` e o arquivo não sai.
- Classificar como `name-only` a coluna com nome de pessoa, celular, e-mail, RG ou texto livre.
- Definir o prazo de retenção ao criar tabela com dado pessoal, com a limpeza em lotes. A auditoria guarda 2
  anos (`audit-retention.service.ts`).

**Não fazer**

- Não chamar `auditLog.create` direto nem deixar gravação sem `await` (o lint recusa os dois).
- Não gravar nome, celular, RG, e-mail nem observações, nem dentro de um registro relacionado.
- Não usar `as unknown as` para montar o registro. Se o tipo recusou, falta a regra do campo.
- Não mandar e-mail nem gerar arquivo dentro da transação.
- Não travar linha de `users` com `FOR UPDATE`: o registro referencia a conta de quem age, e duas pessoas
  editando a conta uma da outra dariam deadlock. Use `lockUser`, ou `lockUsersInOrder` se a escrita muda o
  e-mail.

```ts
// Errado: fora da transação, sem espera e com o celular no registro
void this.auditLog.create({ data: { action: 'UPDATE', entity: 'User', entityId: id, details: { phone } } });

// Correto
await this.prisma.client.$transaction(async (tx) => {
  const saved = await tx.user.update({ where: { id }, data });
  await this.auditRecorder.record(tx, {
    action: 'UPDATE',
    entity: 'User',
    entityId: id,
    userId: caller.sub,
    oldValues: existing,
    newValues: saved,
  });
});
```

`scripts/remove-audit-personal-data.ts` tira os valores pessoais dos registros antigos. Sem argumento, só
conta. Em staging e produção, nem a simulação roda sem autorização do usuário.

### Seed
- O seed é configurado em `prisma.config.ts` (campo `migrations.seed`), **não** no `package.json`.
- O arquivo de seed fica em `prisma/seed.ts` e usa `PrismaClient` + `@prisma/adapter-pg` diretamente (sem NestJS).
- A URL de conexão usa `DIRECT_URL ?? DATABASE_URL`, consistente com `prisma.config.ts` — em ambiente Neon, isso garante conexão direta (sem pooler).
- Todos os upserts utilizam chaves naturais únicas (ex: `Circuit.name`, `Congregation.code`) em vez de IDs fixos, garantindo idempotência e UUIDs aleatórios.
- Para executar:
  - **Dev:** `npm run db:seed`
  - **Staging:** `npm run db:seed:staging` (pede confirmação)
  - **Prod:** `npm run db:seed:prod` (pede confirmação dupla)
- O seed roda da máquina de quem opera, nunca do container: a imagem não leva os arquivos dele.

#### Senhas no seed e nos scripts

O repositório é público: o que está escrito aqui é conhecido por qualquer pessoa, para sempre.

**Fazer**

- Ler a senha de staging e produção com `requirePasswordEnv` (`prisma/seeds/seed-env.ts`), que falha com
  mensagem clara se a variável faltar, estiver vazia ou não seguir a política de senha.
- Validar **todas** as variáveis em `prepareEnvironmentSeed` (`prisma/seeds/run-seed.ts`), antes do
  `seedCommon`, que já grava. Seed que falha no meio deixa o banco pela metade.
- Criar conta de ambiente real com `mustChangePassword: true`.
- Em produção, deixar como está a conta que já existe. Regravar a senha desfaria a troca feita pela pessoa.
- Deixar o arquivo local com credenciais (`staging-*.txt`) com permissão `600`. Seed e script não gravam
  credencial em arquivo.

**Não fazer**

- Não escrever senha, valor reserva (`?? '...'`) nem fórmula (código da congregação, nome, data). Fórmula no
  código é senha publicada.
- Não registrar a senha no console em staging ou produção, nem repeti-la na mensagem de erro.
- Não remover `assertLocalDatabase` do seed de desenvolvimento. Ele é o único com senha escrita no código, e
  só pode ter porque recusa qualquer banco que não seja desta máquina.

```ts
// Errado: a falta da variável vira uma senha que todos conhecem
const password = process.env.ADMIN_PASSWORD ?? 'valor-reserva';

// Correto: sem a variável, o seed para antes de gravar
const password = requirePasswordEnv('ADMIN_PASSWORD');
```

A regra geral, que vale para os dois repositórios, está em `compartilhado/segredos.md`.

### Scripts de Banco de Dados (`scripts/db.sh`)
Todas as operações de banco são centralizadas em `scripts/db.sh`, com aliases no `package.json`:

```bash
# Desenvolvimento
npm run db:migrate          # prisma migrate dev (cria migration)
npm run db:seed             # seed de dev
npm run db:status           # status das migrations
npm run db:reset            # reseta banco (APENAS dev/test)
npm run db:studio           # abre Prisma Studio
npm run db:push             # sincroniza schema sem migration

# Staging (pede confirmação)
npm run db:migrate:staging  # prisma migrate deploy
npm run db:seed:staging

# Produção (pede confirmação dupla)
npm run db:migrate:prod     # prisma migrate deploy
npm run db:seed:prod
```

**Safety nets:**
- `reset` e `push` funcionam **apenas em dev/test**
- `migrate dev` (que cria migrations) funciona **apenas em dev**
- Staging pede confirmação interativa (`y/N`)
- Produção exige digitar `prod` para confirmar

---

### Migration e commit

Migration do Prisma entra **no mesmo commit** da mudança de `schema.prisma` que a originou. Separá-las
produz um commit que não roda sozinho e um histórico em que nenhum dos dois pode ser revertido com
segurança.

---

### Papéis de menor privilégio e intervenção manual em produção

O banco remoto (Neon) separa o acesso por função (SUC-95) — nunca use o papel dono para consulta de
diagnóstico nem para o runtime da API:

- **`suoac_leitura`**: somente leitura (`SELECT` nas tabelas da aplicação). Toda consulta de
  investigação ou diagnóstico em staging e produção usa este papel.
- **`suoac_api`**: runtime da API (`DATABASE_URL` no Coolify). Tem apenas `SELECT`, `INSERT`,
  `UPDATE` e `DELETE` nas tabelas da aplicação — sem `TRUNCATE`, sem DDL (`CREATE`/`ALTER`/`DROP`) e
  sem acesso à tabela `_prisma_migrations`.
- **`neondb_owner`**: dono do banco (`DIRECT_URL` no Coolify). Reservado às migrations automáticas
  no `scripts/docker-entrypoint.sh` e a intervenções pontuais que exijam DDL ou manutenção de papéis.
- **Criação de papéis sempre via SQL:** nunca crie papéis de aplicação pelo console web do Neon,
  porque ele os inclui em `neon_superuser`. Confira em `pg_auth_members` após criar.
- **Sem `.env.production` no disco:** credenciais de produção vivem apenas no cofre de senhas e no
  Coolify. Se uma operação pontual exigir o arquivo local, recrie a partir do cofre, execute e apague
  em seguida. Senhas nunca passam por chat, card, commit ou print.

#### Roteiro obrigatório para intervenção manual em produção

Qualquer escrita feita direto no banco pula o `audit_logs` da aplicação e não deixa trilha automática.
Por isso, toda intervenção manual em produção segue estes cinco passos, nesta ordem:

1. **Criar um branch de backup no Neon** antes de qualquer escrita, com nome datado
   (ex.: `producao-antes-<motivo>-AAAA-MM-DD`).
2. **Rodar em dry-run** primeiro (consulta de leitura ou transação finalizada com `ROLLBACK`, de
   preferência num branch descartável), verificando exatamente quais registros e quantas linhas serão
   tocados.
3. **Aplicar dentro de uma transação com verificação** (`BEGIN; ...` conferência da contagem e do
   resultado esperado antes do `COMMIT;`, abortando com `ROLLBACK;` diante de qualquer divergência).
4. **Conferir o resultado após o `COMMIT`** — validar contagem, integridade dos dados e o fluxo
   correspondente na aplicação.
5. **Comentar no card do Jira** o que foi alterado, quantos registros mudaram, por quê e qual branch
   de backup foi criado (e quando apagá-lo). Nunca registre host, endpoint, string de conexão,
   credencial ou dado pessoal no comentário nem no repositório.
