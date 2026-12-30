import { Body, Controller, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AnyRole } from '../auth/decorators/any-role.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { ConfirmPassengerImportDto } from './dto/confirm-passenger-import.dto';
import { PreviewPassengerImportDto } from './dto/preview-passenger-import.dto';
import type {
  PassengerImportPreviewResponse,
  PassengerImportResponse,
} from './interfaces/passenger-import-response.interface';
import { PassengerImportsService } from './passenger-imports.service';

@ApiTags('PassengerImports')
@Controller('events/:eventId/passenger-imports')
export class PassengerImportsController {
  constructor(private readonly passengerImportsService: PassengerImportsService) {}

  @Post('preview')
  @AnyRole()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Conferir uma lista de passageiros sem gravar nada' })
  async preview(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: PreviewPassengerImportDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<PassengerImportPreviewResponse> {
    return this.passengerImportsService.preview(eventId, dto, user);
  }

  @Post()
  @AnyRole()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Inscrever todos os passageiros da lista, tudo ou nada' })
  async confirm(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: ConfirmPassengerImportDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<PassengerImportResponse> {
    return this.passengerImportsService.confirm(eventId, dto, user);
  }
}
