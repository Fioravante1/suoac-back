---
trigger: always_on
description: Regras de branches, quando commitar e abrir PR, e template de pull request
---

# Branches, commits e pull requests

**Commitar, fazer push e abrir PR acontecem em dois casos: quando o usuário pedir, explicitamente,
ou dentro do fluxo de "implementar o card" (ver `fluxo-de-implementacao.md`), cujo pedido já os
autoriza na branch do card.** Fora disso, terminar a implementação **não** autoriza commitar: deixe o
trabalho na árvore de trabalho e avise que está pronto para revisão. Dentro do fluxo, a revisão do
usuário acontece no PR, e a autorização nunca cobre merge nem push em `main` ou `develop`.

- Branch: `tipo/suc-XX-descricao-curta` (ex.: `feat/suc-23-formulario-login`).
- Commit: ver as regras de commit; a chave do card vai no rodapé.
- Título do PR começa pela chave: `SUC-23 — formulário de entrada`.
- **O PR segue `.github/PULL_REQUEST_TEMPLATE.md`**, que abre preenchido ao criar o PR. Todas as
  seções são obrigatórias: card, o que muda, por que, como verificar, riscos e checklist. "Nada" é
  resposta válida para riscos; deixar a seção em branco não é. Quando o PR alterar contrato de API,
  migration ou variável de ambiente, diga isso explicitamente em **riscos**.
- Um PR por card em cada repositório. Card que toca os dois lados tem um PR no frontend e outro no
  backend, com a mesma chave no título, e cada um cita o outro na seção **Card**. Quando um PR
  carregar mais de um card — o que deve ser exceção justificada —, o título leva o card principal e
  a seção **Card** lista todos.
- Quando o card cresceu no caminho, **o que muda** separa o que a descrição do card pedia do que
  entrou depois, como uma dependência ou um bug achado no caminho, e aponta os commits de cada um.
- A verificação obrigatória do repositório precisa passar inteira antes de o trabalho ser
  considerado pronto. O comando está no `AGENTS.md` de cada repositório.
