import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AnyRole } from '../auth/decorators/any-role.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { ApiErrors } from '../common/openapi/api-errors.decorator';
import { PassengerSuggestionsQueryDto } from './dto/passenger-suggestions-query.dto';
import { PassengerSuggestionResponse } from './interfaces/passenger-suggestion-response.interface';
import { PassengerSuggestionsService } from './passenger-suggestions.service';

@ApiTags('EventPassengers')
@Controller()
export class PassengerSuggestionsController {
  constructor(private readonly passengerSuggestionsService: PassengerSuggestionsService) {}

  @Get('events/:eventId/passenger-suggestions')
  @AnyRole()
  @ApiOperation({ summary: 'Sugerir cadastros anteriores por nome ou RG, com o último evento de cada pessoa' })
  @ApiErrors({
    403: 'Outro circuito ou outra congregação.',
    404: 'Evento ou congregação não encontrados.',
  })
  async findSuggestions(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Query() query: PassengerSuggestionsQueryDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<PassengerSuggestionResponse[]> {
    return this.passengerSuggestionsService.findSuggestions(eventId, user, query);
  }
}
