---
trigger: always_on
description: Senhas e segredos (só do ambiente, sem valor reserva; o que entra no Git é público para sempre)
---

# Senhas e segredos

**Os repositórios são públicos.** Tudo o que entra no Git, inclusive em branch, PR ou commit já apagado,
deve ser tratado como conhecido por qualquer pessoa, para sempre.

## Fazer

- **Leia senha e segredo só do ambiente, e falhe quando faltarem.** A mensagem diz o nome da variável,
  nunca o valor. Variável vazia conta como ausente, e a falha vem antes de qualquer efeito, como gravar
  no banco ou enviar e-mail.
- **Trate senha publicada como perdida.** A correção é trocá-la no ambiente e encerrar as sessões abertas
  com ela. Apagar do código ou reescrever o histórico não resolve, porque a cópia já existe.
- **Em arquivo de exemplo, deixe só o nome da variável**, vazia ou com um texto que o sistema recuse. Um
  exemplo aceito como valor vira senha de alguém.
- **Ao achar um segredo no repositório, diga o arquivo e a linha**, sem repetir o valor, e avise o usuário
  de que ele precisa ser trocado.
- **Guarde credencial gerada em arquivo fora do Git**, com permissão `600`, fora também da imagem de
  contêiner.

## Não fazer

- Não escreva senha, valor reserva nem fórmula de senha em código, seed, script, teste contra ambiente
  real, coleção de API ou documentação. Fórmula é senha: quem lê o código calcula o resultado.
- Não copie valor de segredo para card, comentário, commit, PR, log ou resposta ao usuário.
- Não reaproveite em teste ou em ambiente local uma senha que já valeu em staging ou produção.
- Não abra arquivo de credenciais para "conferir". Confira pelo nome da variável ou pelo comportamento.

```ts
// Errado: sem a variável, o sistema sobe com um segredo que está no Git
const secret = process.env.API_SECRET ?? "segredo-padrao";

// Correto: sem a variável, para com uma mensagem clara
const secret = process.env.API_SECRET;
if (!secret?.trim()) {
  throw new Error("Variável de ambiente API_SECRET não definida.");
}
```

## A exceção: valor descartável

Valor escrito no código é aceitável em teste automatizado e em banco local descartável, com duas condições:
ele nunca valeu em ambiente real, e o próprio código **impede** o uso fora da máquina local, por exemplo
recusando banco que não seja `localhost`. Um comentário pedindo cuidado não é impedimento.
