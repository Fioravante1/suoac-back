import { Module } from '@nestjs/common';
import { EncryptionModule } from '../common/encryption/encryption.module';
import { BusOccupancyController } from './bus-occupancy.controller';
import { BusOccupancyService } from './bus-occupancy.service';
import { BusesController } from './buses.controller';
import { BusesService } from './buses.service';
import { SeatAllocationService } from './seat-allocation.service';

@Module({
  imports: [EncryptionModule],
  controllers: [BusesController, BusOccupancyController],
  providers: [BusesService, BusOccupancyService, SeatAllocationService],
  exports: [BusesService, BusOccupancyService, SeatAllocationService],
})
export class BusesModule {}
