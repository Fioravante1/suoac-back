import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import type { PaginatedResponse } from '../common/interfaces/paginated-response.interface';
import { BusOccupancyService } from './bus-occupancy.service';
import { OCCUPANCY_CRITICAL_THRESHOLD, OCCUPANCY_WARNING_THRESHOLD } from './buses.constants';
import type { BusPassengersResponse } from './interfaces/bus-passengers-response.interface';
import type { EventOccupancyResponse } from './interfaces/event-occupancy-response.interface';
import type { PassengerWithoutSeatResponse } from './interfaces/passenger-without-seat-response.interface';

@ApiTags('Buses')
@Controller()
export class BusOccupancyController {
  constructor(private readonly busOccupancyService: BusOccupancyService) {}

  @Get('events/:eventId/occupancy')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiOperation({
    summary: 'Consultar a ocupação do evento por dia e por ônibus',
    description: `A tela mostra alerta a partir de ${OCCUPANCY_WARNING_THRESHOLD}% e estado crítico a partir de ${OCCUPANCY_CRITICAL_THRESHOLD}% da capacidade do dia.`,
  })
  async getEventOccupancy(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<EventOccupancyResponse> {
    return this.busOccupancyService.getEventOccupancy(eventId, user);
  }

  @Get('events/:eventId/days/:eventDayId/passengers-without-seat')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiOperation({ summary: 'Listar quem está sem poltrona no dia, por ordem de inscrição' })
  async getPassengersWithoutSeat(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('eventDayId', ParseUUIDPipe) eventDayId: string,
    @Query() query: PaginationQueryDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<PaginatedResponse<PassengerWithoutSeatResponse>> {
    return this.busOccupancyService.getPassengersWithoutSeat(eventId, eventDayId, user, query);
  }

  @Get('buses/:busId/passengers')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiOperation({ summary: 'Listar os passageiros de um ônibus por poltrona' })
  async getBusPassengers(
    @Param('busId', ParseUUIDPipe) busId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<BusPassengersResponse> {
    return this.busOccupancyService.getBusPassengers(busId, user);
  }
}
