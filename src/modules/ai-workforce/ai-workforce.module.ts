import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BusinessModule } from '../business/business.module';
import { WalletModule } from '../wallet/wallet.module';
import { AiWorkforceSetting } from './ai-workforce-setting.entity';
import { WorkforcePartner } from './entities/workforce-partner.entity';
import { WorkforceCustomer } from './entities/workforce-customer.entity';
import { WorkforceHire } from './entities/workforce-hire.entity';
import { AiWorkforceController } from './ai-workforce.controller';
import { PartnerController } from './partner.controller';
import { AiWorkforceService } from './ai-workforce.service';
import { WorkforceInsightsService } from './workforce-insights.service';
import { WorkforcePipelineService } from './workforce-pipeline.service';

/** AuthModule is @Global, so AuthService is available without importing it. */
@Module({
  imports: [
    TypeOrmModule.forFeature([AiWorkforceSetting, WorkforcePartner, WorkforceCustomer, WorkforceHire], 'data'),
    BusinessModule,
    WalletModule,
  ],
  controllers: [AiWorkforceController, PartnerController],
  providers: [AiWorkforceService, WorkforceInsightsService, WorkforcePipelineService],
})
export class AiWorkforceModule {}
