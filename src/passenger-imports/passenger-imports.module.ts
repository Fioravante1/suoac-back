import { Module } from '@nestjs/common';
import { BusesModule } from '../buses/buses.module';
import { EncryptionModule } from '../common/encryption/encryption.module';
import { CongregationEventStatusModule } from '../congregation-event-status/congregation-event-status.module';
import { PassengerImportsController } from './passenger-imports.controller';
import { PassengerImportsService } from './passenger-imports.service';

@Module({
  imports: [BusesModule, CongregationEventStatusModule, EncryptionModule],
  controllers: [PassengerImportsController],
  providers: [PassengerImportsService],
})
export class PassengerImportsModule {}
