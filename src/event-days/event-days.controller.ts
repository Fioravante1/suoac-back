import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AnyRole } from '../auth/decorators/any-role.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Roles } from '../auth/decorators/roles.decorator';
import { CreateEventDayDto } from './dto/create-event-day.dto';
import { UpdateEventDayDto } from './dto/update-event-day.dto';
import { EventDaysService } from './event-days.service';
import type { EventDayResponse } from './interfaces/event-day-response.interface';

@ApiTags('EventDays')
@Controller()
export class EventDaysController {
  constructor(private readonly eventDaysService: EventDaysService) {}

  @Get('events/:eventId/days')
  @AnyRole()
  async findByEvent(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<EventDayResponse[]> {
    return this.eventDaysService.findByEvent(eventId, user);
  }

  @Get('event-days/:id')
  @AnyRole()
  async findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload): Promise<EventDayResponse> {
    return this.eventDaysService.findOne(id, user);
  }

  @Post('events/:eventId/days')
  @HttpCode(HttpStatus.CREATED)
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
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
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload): Promise<void> {
    return this.eventDaysService.remove(id, user);
  }

  @Patch('event-days/:id')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateEventDayDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<EventDayResponse> {
    return this.eventDaysService.update(id, dto, user);
  }

  @Patch('event-days/:id/cancel')
  @Roles('CIRCUIT_COORDINATOR')
  async cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload): Promise<EventDayResponse> {
    return this.eventDaysService.cancel(id, user);
  }
}
