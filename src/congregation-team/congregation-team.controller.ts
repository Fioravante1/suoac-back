import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { CongregationTeamService } from './congregation-team.service';
import { PromoteAssistantDto } from './dto/promote-assistant.dto';
import type {
  CongregationTeamMembersResponse,
  CongregationTeamResponse,
  PendingAssistantInvitationResponse,
} from './interfaces/congregation-team-response.interface';

@ApiTags('Congregation Team')
@Roles('CONGREGATION_COORDINATOR')
@Controller('congregations/:congregationId/team')
export class CongregationTeamController {
  constructor(private readonly congregationTeamService: CongregationTeamService) {}

  @Get()
  @ApiOperation({ summary: 'Consultar equipe da própria congregação (coordenador, assistente e convite pendente)' })
  async getTeam(
    @Param('congregationId', ParseUUIDPipe) congregationId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<CongregationTeamResponse> {
    return this.congregationTeamService.getTeam(congregationId, user);
  }

  @Get('members')
  @Roles('CONGREGATION_COORDINATOR', 'CONGREGATION_ASSISTANT')
  @ApiOperation({ summary: 'Listar nome e papel de quem cuida da própria congregação, sem dados de contato' })
  async getMembers(
    @Param('congregationId', ParseUUIDPipe) congregationId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<CongregationTeamMembersResponse> {
    return this.congregationTeamService.getMembers(congregationId, user);
  }

  @Post('assistant')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Promover um assistente enviando convite de acesso para a própria congregação' })
  async promoteAssistant(
    @Param('congregationId', ParseUUIDPipe) congregationId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: PromoteAssistantDto,
  ): Promise<PendingAssistantInvitationResponse> {
    return this.congregationTeamService.promoteAssistant(congregationId, user, dto);
  }

  @Post('assistant/invitation/resend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reenviar convite pendente de assistente da própria congregação' })
  async resendAssistantInvitation(
    @Param('congregationId', ParseUUIDPipe) congregationId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<PendingAssistantInvitationResponse> {
    return this.congregationTeamService.resendAssistantInvitation(congregationId, user);
  }

  @Delete('assistant/invitation')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Cancelar/revogar convite pendente de assistente' })
  async revokeAssistantInvitation(
    @Param('congregationId', ParseUUIDPipe) congregationId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<void> {
    return this.congregationTeamService.revokeAssistantInvitation(congregationId, user);
  }

  @Delete('assistant')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remover acesso do assistente ativo da própria congregação' })
  async removeAssistant(
    @Param('congregationId', ParseUUIDPipe) congregationId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<void> {
    return this.congregationTeamService.removeAssistant(congregationId, user);
  }
}
