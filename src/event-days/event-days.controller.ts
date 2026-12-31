import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AnyRole } from '../auth/decorators/any-role.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Roles } from '../auth/decorators/roles.decorator';
import { ApiErrors } from '../common/openapi/api-errors.decorator';
import { CreateEventDayDto } from './dto/create-event-day.dto';
import { UpdateEventDayDto } from './dto/update-event-day.dto';
import { EventDaysService } from './event-days.service';
import { EventDayResponse } from './interfaces/event-day-response.interface';

@ApiTags('EventDays')
@Controller()
export class EventDaysController {
  constructor(private readonly eventDaysService: EventDaysService) {}

  @Get('events/:eventId/days')
  @AnyRole()
  @ApiErrors({
    403: 'Recurso de outro circuito.',
    404: 'Evento não encontrado.',
  })
  async findByEvent(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<EventDayResponse[]> {
    return this.eventDaysService.findByEvent(eventId, user);
  }

  @Get('event-days/:id')
  @AnyRole()
  @ApiErrors({
    403: 'Recurso de outro circuito.',
    404: 'Dia do evento não encontrado.',
  })
  async findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload): Promise<EventDayResponse> {
    return this.eventDaysService.findOne(id, user);
  }

  @Post('events/:eventId/days')
  @HttpCode(HttpStatus.CREATED)
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiErrors({
    403: 'Recurso de outro circuito.',
    404: 'Evento não encontrado.',
    409: 'O evento já tem um dia nessa data.',
    422: 'Status que não aceita dias (`code` EVENT_STATUS_INVALID) ou limite de dias, com `field` days.',
  })
  async create(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: CreateEventDayDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<EventDayResponse> {
    return this.eventDaysService.create(eventId, dto, user);
  }

  @Delete('event-days/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiErrors({
    403: 'Recurso de outro circuito.',
    404: 'Dia do evento não encontrado.',
    422: 'Evento fora de rascunho (`code` EVENT_STATUS_INVALID) ou último dia do evento, com `field` days.',
  })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload): Promise<void> {
    return this.eventDaysService.remove(id, user);
  }

  @Patch('event-days/:id')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiErrors({
    403: 'Recurso de outro circuito.',
    404: 'Dia do evento não encontrado.',
    422: 'O status do evento não deixa editar, ou o dia está cancelado.',
  })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateEventDayDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<EventDayResponse> {
    return this.eventDaysService.update(id, dto, user);
  }

  @Patch('event-days/:id/cancel')
  @Roles('CIRCUIT_COORDINATOR')
  @ApiErrors({
    403: 'Recurso de outro circuito.',
    404: 'Dia do evento não encontrado.',
    422: 'O status do evento não deixa cancelar dias.',
  })
  async cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload): Promise<EventDayResponse> {
    return this.eventDaysService.cancel(id, user);
  }
}
