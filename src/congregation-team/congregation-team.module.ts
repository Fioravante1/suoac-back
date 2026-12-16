import { Module } from '@nestjs/common';
import { EmailModule } from '../common/email/email.module';
import { CongregationTeamController } from './congregation-team.controller';
import { CongregationTeamService } from './congregation-team.service';

@Module({
  imports: [EmailModule],
  controllers: [CongregationTeamController],
  providers: [CongregationTeamService],
  exports: [CongregationTeamService],
})
export class CongregationTeamModule {}
