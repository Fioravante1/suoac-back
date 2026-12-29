import { Module } from '@nestjs/common';
import { BusesModule } from '../buses/buses.module';
import { PdfModule } from '../common/pdf/pdf.module';
import { XlsxModule } from '../common/xlsx/xlsx.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { EventOverviewService } from './event-overview.service';

@Module({
  imports: [BusesModule, PdfModule, XlsxModule],
  controllers: [DashboardController],
  providers: [DashboardService, EventOverviewService],
})
export class DashboardModule {}
