import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiCallingModule } from '../ai-calling/ai-calling.module';
import { BusinessModule } from '../business/business.module';
import { Contact } from '../conversation/entities/contact.entity';
import { WalletModule } from '../wallet/wallet.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { DeviceGatewayService } from './device-gateway.service';
import { SimCall } from './entities/sim-call.entity';
import { SimMessage } from './entities/sim-message.entity';
import { SimPhone } from './entities/sim-phone.entity';
import { ApiKey } from '../auth/entities/api-key.entity';
import { SimPhoneController } from './sim-phone.controller';
import { SimPhoneService } from './sim-phone.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([SimPhone, SimCall, SimMessage, Contact], 'data'),
    TypeOrmModule.forFeature([ApiKey], 'main'),
    BusinessModule,
    AiCallingModule,
    WorkflowModule,
    WalletModule,
  ],
  controllers: [SimPhoneController],
  providers: [DeviceGatewayService, SimPhoneService],
})
export class SimPhoneModule {}
