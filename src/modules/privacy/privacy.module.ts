import { Module } from '@nestjs/common';
import { AiCallingModule } from '../ai-calling/ai-calling.module';
import { PersonErasureService } from './person-erasure.service';
import { PrivacyController } from './privacy.controller';

@Module({
  imports: [AiCallingModule],
  controllers: [PrivacyController],
  providers: [PersonErasureService],
})
export class PrivacyModule {}
