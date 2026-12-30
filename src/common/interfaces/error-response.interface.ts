import { ApiProperty } from '@nestjs/swagger';

export class ErrorFieldResponse {
  /** Caminho completo do campo, com os índices de lista: `coordinator.password`, `congregations.0.name`. */
  field!: string;
  message!: string;
}

export class InvalidImportRowResponse {
  line!: number;
  status!: string;
}

/**
 * Corpo de toda resposta de erro, montado pelo `AllExceptionsFilter`. Os campos opcionais só aparecem quando
 * existem: o formato básico continua sendo `statusCode`/`message`/`error`.
 */
export class ErrorResponse {
  statusCode!: number;

  /** Frase para a tela. No `400` de validação, uma por restrição violada. */
  @ApiProperty({ oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] })
  message!: string | string[];

  error!: string;

  /**
   * Campo do payload que causou o erro, quando o service souber apontá-lo — por
   * exemplo `circuit.name` no autocadastro (SUC-37), onde conflitos diferentes
   * respondem `409` e a tela precisa saber em qual campo pintar o erro.
   */
  field?: string;

  /**
   * Código de máquina do erro, para o front tratar cada caso sem ler a
   * mensagem — por exemplo os estados do convite (SUC-36), que respondem com
   * status próprios e precisam de telas diferentes.
   */
  code?: string;

  /**
   * Contexto do convite expirado (SUC-67): para quem foi enviado, por quem e
   * quando valeu. A tela do `410` mostra isso, e o erro é a única resposta que
   * ela recebe.
   */
  @ApiProperty({ type: 'object', additionalProperties: true })
  invitation?: Record<string, unknown>;

  /**
   * Todos os campos recusados, quando houver mais de um: os da validação (`400`) e os
   * conflitos de unicidade do autocadastro, que saem juntos para o usuário corrigir tudo
   * num envio. `field` segue apontando o primeiro, para quem só sabe ler um; o `400` de
   * validação não traz `field`.
   */
  fields?: ErrorFieldResponse[];

  /** Tentativas de senha atual que restam na janela (SUC-125); acompanha o `401 INVALID_CURRENT_PASSWORD`. */
  remainingAttempts?: number;

  /** Fim do bloqueio da troca de senha, em ISO 8601 (SUC-125); acompanha o `429 PASSWORD_CHANGE_LOCKED`. */
  lockedUntil?: string;

  /**
   * Segundos até poder tentar de novo; acompanha o `429 PASSWORD_CHANGE_LOCKED` (SUC-125) e o
   * `429 LOGIN_THROTTLED` (SUC-177). Sai também no cabeçalho `Retry-After`.
   */
  retryAfterSeconds?: number;

  /** Linhas recusadas da lista de passageiros (SUC-162); acompanha o `422 PASSENGER_IMPORT_INVALID_ROWS`. */
  invalidRows?: InvalidImportRowResponse[];
}
