import { Global, Module } from '@nestjs/common';
import { AuditRecorder } from './audit-recorder.service';
import { AuditRetentionService } from './audit-retention.service';

@Global()
@Module({
  providers: [AuditRecorder, AuditRetentionService],
  exports: [AuditRecorder],
})
export class AuditLogModule {}
