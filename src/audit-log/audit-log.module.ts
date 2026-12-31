import { Global, Module } from '@nestjs/common';
import { AuditRecorder } from './audit-recorder.service';

@Global()
@Module({
  providers: [AuditRecorder],
  exports: [AuditRecorder],
})
export class AuditLogModule {}
