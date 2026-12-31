import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AnyRole } from '../auth/decorators/any-role.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import { ApiErrors } from '../common/openapi/api-errors.decorator';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateMyProfileDto } from './dto/update-my-profile.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { PaginatedUsersResponse, UserResponse } from './interfaces/user-response.interface';
import { UsersService } from './users.service';

@ApiTags('Users')
@Controller()
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Post('circuits/:circuitId/users')
  @HttpCode(HttpStatus.CREATED)
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiErrors({
    403: 'Papel de congregação, outro circuito, ou assistente do circuito criando conta de CIRCUIT_COORDINATOR.',
    404: 'Circuito ou congregação não encontrados.',
    409: 'E-mail já cadastrado.',
    422: 'Congregação de outro circuito.',
  })
  async create(
    @Param('circuitId', ParseUUIDPipe) circuitId: string,
    @Body() dto: CreateUserDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<UserResponse> {
    return this.usersService.create(circuitId, dto, user);
  }

  @Get('circuits/:circuitId/users')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiErrors({ 403: 'Papel de congregação ou outro circuito.', 404: 'Circuito não encontrado.' })
  async findByCircuit(
    @Param('circuitId', ParseUUIDPipe) circuitId: string,
    @Query() query: PaginationQueryDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<PaginatedUsersResponse> {
    return this.usersService.findByCircuit(circuitId, user, query.page ?? 1, query.limit ?? 20);
  }

  @Get('users/me')
  @AnyRole()
  @ApiErrors({ 404: 'Usuário não encontrado.' })
  async findMe(@CurrentUser() user: JwtPayload): Promise<UserResponse> {
    return this.usersService.findMe(user);
  }

  @Patch('users/me')
  @AnyRole()
  @ApiErrors({ 404: 'Usuário não encontrado.' })
  async updateMe(@Body() dto: UpdateMyProfileDto, @CurrentUser() user: JwtPayload): Promise<UserResponse> {
    return this.usersService.updateMe(dto, user);
  }

  @Get('users/:id')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiErrors({ 403: 'Papel de congregação ou outro circuito.', 404: 'Usuário não encontrado.' })
  async findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload): Promise<UserResponse> {
    return this.usersService.findOne(id, user);
  }

  @Patch('users/:id')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiErrors({
    403: 'Papel de congregação, outro circuito, mudança do próprio papel ou da própria senha, ou assistente do circuito alterando conta de CIRCUIT_COORDINATOR ou atribuindo esse papel.',
    422: 'Congregação de outro circuito, ou papel de congregação para conta sem congregação.',
    404: 'Usuário ou congregação não encontrados.',
    409: 'E-mail já cadastrado.',
  })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<UserResponse> {
    return this.usersService.update(id, dto, user);
  }

  @Delete('users/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiErrors({
    403: 'Papel de congregação, outro circuito, a própria conta, ou assistente do circuito desativando conta de CIRCUIT_COORDINATOR.',
    404: 'Usuário não encontrado.',
  })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload): Promise<void> {
    return this.usersService.remove(id, user);
  }
}
