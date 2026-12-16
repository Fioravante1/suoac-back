import { Module } from '@nestjs/common';
import { PdfModule } from '../common/pdf/pdf.module';
import { XlsxModule } from '../common/xlsx/xlsx.module';
import { RefundsController } from './refunds.controller';
import { RefundsService } from './refunds.service';

@Module({
  imports: [PdfModule, XlsxModule],
  controllers: [RefundsController],
  providers: [RefundsService],
  exports: [RefundsService],
})
export class RefundsModule {}
