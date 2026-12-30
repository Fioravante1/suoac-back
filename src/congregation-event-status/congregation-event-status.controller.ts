import { Body, Controller, Get, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { AnyRole } from '../auth/decorators/any-role.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { UpdateCongregationEventStatusDto } from './dto/update-congregation-event-status.dto';
import { CongregationEventStatusService } from './congregation-event-status.service';
import type { CongregationEventStatusResponse } from './interfaces/congregation-event-status-response.interface';

@ApiTags('CongregationEventStatus')
@Controller()
export class CongregationEventStatusController {
  constructor(private readonly congregationEventStatusService: CongregationEventStatusService) {}

  // Sem paginação: retorna todas as congregações do circuito (~10-30).
  // Dashboard precisa da visão completa para o CC/CA; volume limitado pelo tamanho do circuito.
  @Get('events/:eventId/congregation-statuses')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  async findByEvent(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<CongregationEventStatusResponse[]> {
    return this.congregationEventStatusService.findByEvent(eventId, user);
  }

  @Get('events/:eventId/congregation-statuses/:congregationId')
  @AnyRole()
  @ApiOkResponse({ description: 'Status da lista da congregação no evento.' })
  async findOne(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('congregationId', ParseUUIDPipe) congregationId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<CongregationEventStatusResponse> {
    return this.congregationEventStatusService.findOne(eventId, congregationId, user);
  }

  @Patch('events/:eventId/congregation-statuses/:congregationId')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT', 'CONGREGATION_COORDINATOR')
  async updateStatus(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('congregationId', ParseUUIDPipe) congregationId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateCongregationEventStatusDto,
  ): Promise<CongregationEventStatusResponse> {
    return this.congregationEventStatusService.updateStatus(eventId, congregationId, user, dto);
  }
}
