---
trigger: model_decision
description: Quando criar ou editar documentação OpenAPI/Swagger em controllers (src/**/*.controller.ts), DTOs (src/**/dto/**) ou interfaces de resposta (src/**/interfaces/**)
paths:
  - "src/**/*.controller.ts"
  - "src/**/dto/**"
  - "src/**/interfaces/**"
  - "src/common/openapi/**"
---

# Documentacao da API (Swagger / OpenAPI)

O projeto utiliza `@nestjs/swagger` para gerar documentação interativa OpenAPI 3.0 automaticamente.

- **URL:** `http://localhost:8080/api/docs` (disponível apenas quando `NODE_ENV !== 'production'`).
- **CLI Plugin:** Configurado em `nest-cli.json` com `classValidatorShim: true` e `introspectComments: true`. Isso significa que os decorators `@ApiProperty()` **não precisam ser adicionados manualmente** nos DTOs — o plugin infere os tipos automaticamente a partir do TypeScript e dos decorators do `class-validator`.
- **`@ApiTags()`:** Todo controller **deve** ter o decorator `@ApiTags('NomeDoRecurso')` para agrupar endpoints na UI do Swagger.
- **`PartialType`:** Em DTOs de update que usam `PartialType`, o import **deve** vir de `@nestjs/swagger` (não de `@nestjs/mapped-types`), para que os metadados OpenAPI sejam propagados corretamente.
  ```typescript
  // Correto
  import { PartialType } from '@nestjs/swagger';
  // Errado
  import { PartialType } from '@nestjs/mapped-types';
  ```

### O contrato exportado (`docs/openapi.json`)

O arquivo é a fonte do contrato entre os dois repositórios: o front gera dele os tipos das respostas. Descrição
errada vira tipo errado do outro lado, e o build de lá passa.

**Fazer**

- **Atualizar o Swagger junto com a rota, incluindo os erros, e rodar `npm run openapi:export`.** O arquivo entra no
  mesmo commit; o CI (`npm run openapi:check`) acusa o que ficou para trás. O comando não usa banco nem `.env`.
- **Declarar a resposta como `class` em `interfaces/{entidade}-response.interface.ts`.** O plugin só enxerga classe, e
  só em arquivo com esse sufixo (ou `.dto.ts`). Objeto dentro de objeto ganha classe própria.
- **Dizer a lista de valores** com `@ApiProperty({ enum: EventStatus, enumName: 'EventStatus' })` quando o campo é
  `string` no TypeScript.
- **Dar uma classe à lista paginada** (`PaginatedEventsResponse`): o plugin não lê `PaginatedResponse<T>`.
- **Descrever as recusas da rota com `@ApiErrors({ 404: '...', 422: '...' })`**, com o `code` quando houver. O que vale
  para toda rota já está na resposta `default`.
- **Passar `type` ao usar `@ApiOkResponse` ou `@ApiCreatedResponse`**: o decorator substitui o que o plugin leu.
- **Ao descrever um assunto novo, incluir a tag em `DESCRIBED_TAGS`** (`openapi-contract.spec.ts`), para a resposta não
  voltar a ser genérica.

**Não fazer**

- **Não editar `docs/openapi.json` à mão.**
- **Não mudar a resposta para ela caber na descrição.** Os testes E2E que usam `createTestApp` comparam cada resposta
  com o contrato; se acusarem, quem está errada é a descrição.
- **Não pôr em comentário de DTO, resposta ou controller nada que não possa ser público**: ele vai para o arquivo.

```ts
// Errado: interface não chega ao Swagger, e o front recebe um objeto vazio
export interface BusResponse {
  status: string;
}

// Correto
export class BusResponse {
  @ApiProperty({ enum: BusStatus, enumName: 'BusStatus' })
  status!: string;
}
```
