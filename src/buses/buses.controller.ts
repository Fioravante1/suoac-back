import { Body, Controller, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { BusesService } from './buses.service';
import { CreateBusesDto } from './dto/create-buses.dto';
import type { BusResponse } from './interfaces/bus-response.interface';

@ApiTags('Buses')
@Controller()
export class BusesController {
  constructor(private readonly busesService: BusesService) {}

  @Post('events/:eventId/buses')
  @HttpCode(HttpStatus.CREATED)
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiOperation({ summary: 'Cadastrar ônibus em um ou mais dias do evento' })
  async create(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: CreateBusesDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<BusResponse[]> {
    return this.busesService.create(eventId, dto, user);
  }
}
