import { Controller, Get, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { AnyRole } from '../auth/decorators/any-role.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { ExportFormatQueryDto } from '../common/dto/export-format-query.dto';
import { DashboardService } from './dashboard.service';
import { DashboardQueryDto } from './dto/dashboard-query.dto';
import { EventOverviewService } from './event-overview.service';
import type { DashboardResponse } from './interfaces/congregation-dashboard-response.interface';
import type { EventOverviewResponse } from './interfaces/event-overview-response.interface';
import type { FinancialSummaryResponse } from './interfaces/financial-summary-response.interface';

@ApiTags('Dashboard')
@Controller()
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly eventOverviewService: EventOverviewService,
  ) {}

  @Get('events/:eventId/dashboard')
  @AnyRole()
  async getDashboard(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Query() query: DashboardQueryDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<DashboardResponse> {
    return this.dashboardService.getDashboard(eventId, user, query.congregationId);
  }

  @Get('events/:eventId/overview')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiOperation({ summary: 'Consultar o ranking de pagamento e as pendências do evento' })
  async getOverview(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<EventOverviewResponse> {
    return this.eventOverviewService.getOverview(eventId, user);
  }

  @Get('events/:eventId/financial-summary')
  @AnyRole()
  async getFinancialSummary(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<FinancialSummaryResponse> {
    return this.dashboardService.getFinancialSummary(eventId, user);
  }

  @Get('circuits/:circuitId/events/:eventId/financial-summary/export')
  @AnyRole()
  async exportFinancialSummary(
    @Param('circuitId', ParseUUIDPipe) circuitId: string,
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Query() query: ExportFormatQueryDto,
    @CurrentUser() user: JwtPayload,
    @Res() reply: FastifyReply,
  ): Promise<FastifyReply> {
    const result = await this.dashboardService.exportFinancialSummary(circuitId, eventId, user, query.format ?? 'pdf');

    return reply
      .header('Content-Type', result.contentType)
      .header('Content-Disposition', `attachment; filename="${result.filename}"`)
      .send(result.buffer);
  }
}
