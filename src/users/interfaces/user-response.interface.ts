import { ApiProperty } from '@nestjs/swagger';
import { type PaginatedResponse, PaginationMeta } from '../../common/interfaces/paginated-response.interface';
import { UserRole } from '../../generated/prisma/enums';

/**
 * Representacao de um User na API.
 * Usado como tipo de retorno nos controllers e services.
 * passwordHash deliberadamente omitido.
 */
export class UserResponse {
  id!: string;
  name!: string;
  email!: string;
  /** Celular em dígitos (DDD + 8/9 dígitos). Visível ao próprio usuário e a papéis de circuito (SUC-62). */
  phone!: string | null;
  @ApiProperty({ enum: UserRole, enumName: 'UserRole' })
  role!: string;
  isActive!: boolean;
  mustChangePassword!: boolean;
  circuitId!: string;
  congregationId!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export class PaginatedUsersResponse implements PaginatedResponse<UserResponse> {
  data!: UserResponse[];
  meta!: PaginationMeta;
}
