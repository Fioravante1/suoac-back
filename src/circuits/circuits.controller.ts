import { Body, Controller, Get, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
import { ApiForbiddenResponse, ApiNotFoundResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import type { CircuitSummaryResponse } from './interfaces/circuit-summary-response.interface';
import { AnyRole } from '../auth/decorators/any-role.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { CircuitsService } from './circuits.service';
import { UpdateCircuitDto } from './dto/update-circuit.dto';
import type { CircuitResponse, OwnCircuitResponse } from './interfaces/circuit-response.interface';

@ApiTags('Circuits')
@Controller('circuits')
export class CircuitsController {
  constructor(private readonly circuitsService: CircuitsService) {}

  @Get('me')
  @AnyRole()
  @ApiOkResponse({
    description:
      'Circuito do usuário, com a contagem de congregações ativas e os assistentes ativos (vazio para papéis da congregação)',
    schema: {
      type: 'object',
      required: ['id', 'name', 'city', 'state', 'createdAt', 'updatedAt', 'congregationCount', 'assistants'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string' },
        city: { type: 'string' },
        state: { type: 'string' },
        createdAt: { type: 'string', format: 'date-time' },
        updatedAt: { type: 'string', format: 'date-time' },
        congregationCount: { type: 'integer' },
        assistants: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'name'],
            properties: { id: { type: 'string', format: 'uuid' }, name: { type: 'string' } },
          },
        },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Circuito do usuário não encontrado.' })
  async findOwn(@CurrentUser() user: JwtPayload): Promise<OwnCircuitResponse> {
    return this.circuitsService.findOwn(user);
  }

  @Get(':circuitId/summary')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiOkResponse({
    description: 'Contagens de congregações ativas, coordenadores ativos e convites pendentes',
    schema: {
      type: 'object',
      required: ['activeCongregationCount', 'activeCoordinatorCount', 'pendingInvitationCount'],
      properties: {
        activeCongregationCount: { type: 'integer' },
        activeCoordinatorCount: { type: 'integer' },
        pendingInvitationCount: { type: 'integer' },
      },
    },
  })
  async getSummary(
    @Param('circuitId', ParseUUIDPipe) circuitId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<CircuitSummaryResponse> {
    return this.circuitsService.getSummary(circuitId, user);
  }

  @Get(':id')
  @AnyRole()
  async findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload): Promise<CircuitResponse> {
    return this.circuitsService.findOne(id, user);
  }

  @Patch(':id')
  @Roles('CIRCUIT_COORDINATOR', 'CIRCUIT_ASSISTANT')
  @ApiForbiddenResponse({ description: 'Papel de congregação ou outro circuito.' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCircuitDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<CircuitResponse> {
    return this.circuitsService.update(id, dto, user);
  }
}
