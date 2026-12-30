import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { AnyRole } from '../auth/decorators/any-role.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { CreateRefundDto } from './dto/create-refund.dto';
import { ExportRefundsQueryDto } from './dto/export-refunds-query.dto';
import { ListRefundsQueryDto } from './dto/list-refunds-query.dto';
import type { EventRefundsSummaryResponse, RefundResponse } from './interfaces/refund-response.interface';
import { RefundsService } from './refunds.service';

@ApiTags('Refunds')
@Controller()
export class RefundsController {
  constructor(private readonly refundsService: RefundsService) {}

  @Get('events/:eventId/refunds/summary')
  @AnyRole()
  @ApiOperation({ summary: 'Resumo de devoluções por congregação de um evento cancelado' })
  async getSummary(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<EventRefundsSummaryResponse> {
    return this.refundsService.getSummary(eventId, user);
  }

  @Get('events/:eventId/refunds/export')
  @AnyRole()
  @ApiOperation({ summary: 'Exportar lista de devoluções de um evento cancelado (XLSX ou PDF)' })
  async exportSummary(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Query() query: ExportRefundsQueryDto,
    @CurrentUser() user: JwtPayload,
    @Res() reply: FastifyReply,
  ): Promise<FastifyReply> {
    const result = await this.refundsService.exportSummary(eventId, user, query);

    return reply
      .header('Content-Type', result.contentType)
      .header('Content-Disposition', `attachment; filename="${result.filename}"`)
      .send(result.buffer);
  }

  @Get('events/:eventId/refunds')
  @AnyRole()
  @ApiOperation({ summary: 'Listar lançamentos de devolução de um evento cancelado' })
  async findByEvent(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Query() query: ListRefundsQueryDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<RefundResponse[]> {
    return this.refundsService.findByEvent(eventId, user, query);
  }

  @Post('events/:eventId/refunds')
  @AnyRole()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Registrar devolução para uma congregação em evento cancelado' })
  async create(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateRefundDto,
  ): Promise<RefundResponse> {
    return this.refundsService.create(eventId, user, dto);
  }

  @Delete('refunds/:id')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Estornar/remover um lançamento de devolução' })
  @ApiForbiddenResponse({ description: 'Papel de congregação ou outro circuito.' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload): Promise<void> {
    return this.refundsService.remove(id, user);
  }
}
