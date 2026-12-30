import { Module } from '@nestjs/common';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { BusesModule } from '../buses/buses.module';
import { EncryptionModule } from '../common/encryption/encryption.module';
import { PdfModule } from '../common/pdf/pdf.module';
import { XlsxModule } from '../common/xlsx/xlsx.module';
import { CongregationEventStatusModule } from '../congregation-event-status/congregation-event-status.module';
import { PassengersModule } from '../passengers/passengers.module';
import { EventPassengersController } from './event-passengers.controller';
import { EventPassengersService } from './event-passengers.service';
import { PassengerSuggestionsController } from './passenger-suggestions.controller';
import { PassengerSuggestionsService } from './passenger-suggestions.service';

@Module({
  imports: [
    PassengersModule,
    EncryptionModule,
    CongregationEventStatusModule,
    PdfModule,
    XlsxModule,
    AuditLogModule,
    BusesModule,
  ],
  controllers: [EventPassengersController, PassengerSuggestionsController],
  providers: [EventPassengersService, PassengerSuggestionsService],
  exports: [EventPassengersService],
})
export class EventPassengersModule {}
