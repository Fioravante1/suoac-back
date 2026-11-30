/**
 * Representação de um Circuit na API.
 * Usado como tipo de retorno nos controllers e services.
 */
export interface CircuitResponse {
  id: string;
  name: string;
  city: string;
  state: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Assistente ativo do circuito, como o bloco "Circuito" do menu da conta o mostra. */
export interface CircuitAssistantSummary {
  id: string;
  name: string;
}

/**
 * Resposta de `GET /circuits/me`: o circuito mais o que o menu da conta precisa mostrar, para não
 * exigir uma segunda requisição pela contagem nem a paginação dos usuários pelo assistente.
 * `assistants` vem vazio para os papéis da congregação, que não o exibem.
 */
export interface OwnCircuitResponse extends CircuitResponse {
  congregationCount: number;
  assistants: CircuitAssistantSummary[];
}
