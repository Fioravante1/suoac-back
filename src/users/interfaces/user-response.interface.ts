/**
 * Representacao de um User na API.
 * Usado como tipo de retorno nos controllers e services.
 * passwordHash deliberadamente omitido.
 */
export interface UserResponse {
  id: string;
  name: string;
  email: string;
  /** Celular em dígitos (DDD + 8/9 dígitos). Visível ao próprio usuário e a papéis de circuito (SUC-62). */
  phone: string | null;
  role: string;
  isActive: boolean;
  mustChangePassword: boolean;
  circuitId: string;
  congregationId: string | null;
  createdAt: Date;
  updatedAt: Date;
}
