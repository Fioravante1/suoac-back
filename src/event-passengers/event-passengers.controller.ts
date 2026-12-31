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
  Res,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { AnyRole } from '../auth/decorators/any-role.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { MoveSeatDto } from '../buses/dto/move-seat.dto';
import { MoveSeatResponse } from '../buses/interfaces/move-seat-response.interface';
import { SeatReassignmentService } from '../buses/seat-reassignment.service';
import { XLSX_CONTENT_TYPE } from '../common/export/export.constants';
import { ApiErrors } from '../common/openapi/api-errors.decorator';
import { CreateEventPassengerDto } from './dto/create-event-passenger.dto';
import { EventPassengerQueryDto } from './dto/event-passenger-query.dto';
import { ExportPassengersQueryDto } from './dto/export-passengers-query.dto';
import { UpdateEventPassengerDaysDto } from './dto/update-event-passenger-days.dto';
import { EventPassengersService } from './event-passengers.service';
import { EventPassengerResponse, PaginatedPassengerResponse } from './interfaces/event-passenger-response.interface';

@ApiTags('EventPassengers')
@Controller()
export class EventPassengersController {
  constructor(
    private readonly eventPassengersService: EventPassengersService,
    private readonly seatReassignmentService: SeatReassignmentService,
  ) {}

  @Post('events/:eventId/passengers')
  @AnyRole()
  @HttpCode(HttpStatus.CREATED)
  @ApiErrors({
    403: 'Outro circuito, outra congregação, ou congregação que não participa do evento (`code` CONGREGATION_NOT_PARTICIPATING).',
    404: 'Evento ou passageiro não encontrado.',
    409: 'O passageiro, ou outro com o mesmo RG, já está inscrito no evento.',
    422: 'Evento fora de inscrições abertas, lista da congregação finalizada, prazo encerrado, dias inválidos, pagamento inválido ou dados do passageiro incompletos.',
  })
  async create(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateEventPassengerDto,
  ): Promise<EventPassengerResponse> {
    return this.eventPassengersService.create(eventId, user, dto);
  }

  @Get('events/:eventId/passengers')
  @AnyRole()
  @ApiErrors({
    403: 'Outro circuito, outra congregação, ou congregação que não participa do evento (`code` CONGREGATION_NOT_PARTICIPATING).',
    404: 'Evento ou congregação não encontrados.',
    422: 'Dia do filtro não pertence ao evento.',
  })
  async findByEvent(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Query() query: EventPassengerQueryDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<PaginatedPassengerResponse> {
    return this.eventPassengersService.findByEvent(eventId, user, query);
  }

  @Get('circuits/:circuitId/events/:eventId/passengers/export.pdf')
  @AnyRole()
  @ApiOkResponse({
    description: 'Lista de passageiros em PDF.',
    content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiErrors({
    403: 'Outro circuito, outra congregação, congregação que não participa, ou lista com RG para papel de congregação.',
    404: 'Evento ou congregação não encontrados.',
    422: 'Inscritos demais para um arquivo só: exporte por congregação.',
  })
  async exportPdf(
    @Param('circuitId', ParseUUIDPipe) circuitId: string,
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Query() query: ExportPassengersQueryDto,
    @CurrentUser() user: JwtPayload,
    @Res() reply: FastifyReply,
  ): Promise<FastifyReply> {
    const variant = query.variant ?? 'boarding';
    const result = await this.eventPassengersService.exportPdf(circuitId, eventId, user, {
      congregationId: query.congregationId,
      variant,
    });

    // [ACHADO #7] sanitiza o código da congregação antes de compor o filename
    const safeCode = result.congregationCode?.replace(/[^a-zA-Z0-9_-]/g, '-');
    const variantLabel = variant === 'carrier' ? 'empresa' : 'embarque';
    const filename = safeCode
      ? `inscritos-${variantLabel}-${safeCode}-${eventId}.pdf`
      : `inscritos-${variantLabel}-${eventId}.pdf`;

    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="${filename}"`)
      .send(result.buffer);
  }

  @Get('circuits/:circuitId/events/:eventId/passengers/export.xlsx')
  @AnyRole()
  @ApiOkResponse({
    description: 'Lista de passageiros em planilha.',
    content: { [XLSX_CONTENT_TYPE]: { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiErrors({
    403: 'Outro circuito, outra congregação, congregação que não participa, ou lista com RG para papel de congregação.',
    404: 'Evento ou congregação não encontrados.',
    422: 'Inscritos demais para um arquivo só: exporte por congregação.',
  })
  async exportXlsx(
    @Param('circuitId', ParseUUIDPipe) circuitId: string,
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Query() query: ExportPassengersQueryDto,
    @CurrentUser() user: JwtPayload,
    @Res() reply: FastifyReply,
  ): Promise<FastifyReply> {
    const variant = query.variant ?? 'boarding';
    const result = await this.eventPassengersService.exportXlsx(circuitId, eventId, user, {
      congregationId: query.congregationId,
      variant,
    });

    // Sanitiza o código da congregação antes de compor o filename (mesmo padrão do PDF).
    const safeCode = result.congregationCode?.replace(/[^a-zA-Z0-9_-]/g, '-');
    const variantLabel = variant === 'carrier' ? 'empresa' : 'embarque';
    const filename = safeCode
      ? `inscritos-${variantLabel}-${safeCode}-${eventId}.xlsx`
      : `inscritos-${variantLabel}-${eventId}.xlsx`;

    return reply
      .header('Content-Type', XLSX_CONTENT_TYPE)
      .header('Content-Disposition', `attachment; filename="${filename}"`)
      .send(result.buffer);
  }

  @Get('event-passengers/:id')
  @AnyRole()
  @ApiErrors({
    403: 'Outro circuito ou outra congregação.',
    404: 'Inscrição não encontrada.',
  })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<EventPassengerResponse> {
    return this.eventPassengersService.findOne(id, user);
  }

  @Patch('event-passengers/:id/days')
  @AnyRole()
  @ApiErrors({
    403: 'Outro circuito, outra congregação, ou congregação que não participa do evento (`code` CONGREGATION_NOT_PARTICIPATING).',
    404: 'Inscrição não encontrada.',
    422: 'Evento fora de inscrições abertas, lista da congregação finalizada, prazo encerrado ou dia inválido.',
  })
  async updateDays(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateEventPassengerDaysDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<EventPassengerResponse> {
    return this.eventPassengersService.updateDays(id, dto, user);
  }

  @Patch('event-passengers/:id/days/:eventDayId/seat')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiOperation({ summary: 'Trocar a poltrona do passageiro por uma livre do mesmo dia' })
  @ApiErrors({
    400: 'Ônibus de outro dia ou poltrona acima da capacidade, com `field`.',
    403: 'Recurso de outro circuito.',
    404: 'Inscrição, dia ou ônibus não encontrado.',
    409: 'Poltrona ocupada (`code` SEAT_TAKEN), dia cancelado (EVENT_DAY_CANCELLED) ou status que não aceita troca (EVENT_STATUS_INVALID).',
  })
  async moveSeat(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('eventDayId', ParseUUIDPipe) eventDayId: string,
    @Body() dto: MoveSeatDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<MoveSeatResponse> {
    return this.seatReassignmentService.moveSeat(id, eventDayId, dto, user);
  }

  @Delete('event-passengers/:id')
  @AnyRole()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiErrors({
    403: 'Outro circuito, outra congregação, ou congregação que não participa do evento (`code` CONGREGATION_NOT_PARTICIPATING).',
    404: 'Inscrição não encontrada.',
    422: 'Evento fora de inscrições abertas, lista da congregação finalizada ou prazo encerrado.',
  })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload): Promise<void> {
    return this.eventPassengersService.remove(id, user);
  }
}
