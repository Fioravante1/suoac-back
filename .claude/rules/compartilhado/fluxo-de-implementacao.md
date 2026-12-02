---
trigger: always_on
description: Fluxo de entrega de um card — implementar, revisar, corrigir e abrir o PR sem intervenção
---

# Fluxo de implementação de um card

Quando o usuário pede para implementar um card ("implementa o SUC-123"), o pedido **autoriza o
fluxo inteiro**, da branch ao PR aberto. O card já chega com a implementação planejada; o agente
principal orquestra e entrega o PR pronto.

1. **Preparação.** Leia o card e o plano, mova o card para `Em andamento` e crie a branch
   `tipo/suc-XX-descricao-curta` a partir de `develop`. Decisão em aberto no plano é do usuário:
   pare e pergunte antes de seguir.
2. **Implementação.** Delegue ao subagente `implementador` (modelo Sonnet). Ele implementa o plano,
   escreve os testes e deixa a verificação obrigatória do repositório passando — no frontend,
   também `yarn build` e o E2E. Ele **não** commita.
3. **Revisão.** Delegue ao subagente `revisor` (modelo Opus, somente leitura, contexto limpo). Ele
   recebe o card, o plano e o diff, e confere o diff contra as regras do repositório. Devolve
   achados com arquivo, linha e cenário de falha.
4. **Correção.** Corrija os achados válidos e justifique os que descartar. Rode a verificação
   de novo. No máximo **2 ciclos** de revisão e correção; sobrando achado relevante, abra o PR
   como rascunho (draft) e descreva o problema nos **riscos**.
5. **Entrega.** Commits separados por trecho, conforme `commits.md`; push; PR conforme
   `branches-e-prs.md`; card em `Em análise` com um comentário do que foi entregue.
6. **Relatório.** Mande ao usuário o link do PR, o que a revisão encontrou e o que foi corrigido.

## Limites da autorização

A autorização vale para **a branch do card** e só para aquele card:

- Nunca faça merge, push em `main` ou `develop`, nem force push.
- Card que toca os dois repositórios gera dois PRs, um por repositório.
- Trabalho fora do card (outro card, ajuste de regra, mudança de infraestrutura) continua exigindo
  pedido explícito.
- Pedido que não seja "implementar o card" — "ajusta isso", "corrige aquilo" — não autoriza commit:
  deixe na árvore de trabalho e avise.
