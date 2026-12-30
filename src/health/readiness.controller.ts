import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { ReadinessService } from './readiness.service';

@ApiTags('Health')
@Controller('ready')
export class ReadinessController {
  constructor(private readonly readinessService: ReadinessService) {}

  /** Responde 200 com o banco acessível e 503 sem ele. O `/health` diz só se o processo está no ar. */
  @Public()
  @Get()
  async check(): Promise<{ status: string }> {
    await this.readinessService.assertReady();

    return { status: 'ok' };
  }
}
