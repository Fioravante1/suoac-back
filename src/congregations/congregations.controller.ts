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
import { Roles } from '../auth/decorators/roles.decorator';
import { AnyRole } from '../auth/decorators/any-role.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import type { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import { CongregationsService } from './congregations.service';
import { CreateCongregationDto } from './dto/create-congregation.dto';
import { UpdateCongregationDto } from './dto/update-congregation.dto';
import type { CongregationResponse } from './interfaces/congregation-response.interface';

@ApiTags('Congregations')
@Controller()
export class CongregationsController {
  constructor(private readonly congregationsService: CongregationsService) {}

  @Post('circuits/:circuitId/congregations')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Param('circuitId', ParseUUIDPipe) circuitId: string,
    @Body() dto: CreateCongregationDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<CongregationResponse> {
    return this.congregationsService.create(circuitId, dto, user);
  }

  @Get('circuits/:circuitId/congregations')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  async findByCircuit(
    @Param('circuitId', ParseUUIDPipe) circuitId: string,
    @Query() query: PaginationQueryDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<PaginatedResponse<CongregationResponse>> {
    return this.congregationsService.findByCircuit(circuitId, user, query.page ?? 1, query.limit ?? 20);
  }

  @Get('congregations/:id')
  @AnyRole()
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<CongregationResponse> {
    return this.congregationsService.findOne(id, user);
  }

  @Patch('congregations/:id')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCongregationDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<CongregationResponse> {
    return this.congregationsService.update(id, dto, user);
  }

  @Delete('congregations/:id')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload): Promise<void> {
    return this.congregationsService.remove(id, user);
  }
}
