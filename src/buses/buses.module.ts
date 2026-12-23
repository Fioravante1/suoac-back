import { Module } from '@nestjs/common';
import { BusesController } from './buses.controller';
import { BusesService } from './buses.service';
import { SeatAllocationService } from './seat-allocation.service';

@Module({
  controllers: [BusesController],
  providers: [BusesService, SeatAllocationService],
  exports: [BusesService, SeatAllocationService],
})
export class BusesModule {}
