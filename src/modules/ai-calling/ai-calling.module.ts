import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { VoiceAgent } from './entities/voice-agent.entity';
import { AiCall } from './entities/ai-call.entity';
import { AiCallBatch } from './entities/ai-call-batch.entity';
import { CallList } from './entities/call-list.entity';
import { CallListContact } from './entities/call-list-contact.entity';
import { CallListsService } from './call-lists.service';
import { CallListsController } from './call-lists.controller';
import { AiCallingSetting } from './entities/ai-calling-setting.entity';
import { AiCallingBusinessSetting } from './entities/ai-calling-business-setting.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { ContactConsent } from '../campaign/entities/contact-consent.entity';
import { Session } from '../session/entities/session.entity';
import { AiModule } from '../ai/ai.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { MessageModule } from '../message/message.module';
import { ConversationModule } from '../conversation/conversation.module';
import { BusinessModule } from '../business/business.module';
import { AiCallingService } from './ai-calling.service';
import { CallOutcomeService } from './call-outcome.service';
import { CallRunnerService } from './call-runner.service';
import { DialerService } from './dialer.service';
import { SPEECH_FACTORY } from './call-runner.service';
import { ProviderSettingsService } from './provider-settings.service';
import { sarvamSpeech } from './sarvam';
import { MediaGatewayService } from './media-gateway.service';
import { AiCallingLogService } from './ai-calling-log.service';
import { TwilioGatherService } from './twilio-gather.service';
import { AiCallingController, AiCallingTwilioController, AiCallingVoiceController } from './ai-calling.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature(
      [
        VoiceAgent,
        AiCall,
        AiCallBatch,
        CallList,
        CallListContact,
        AiCallingSetting,
        AiCallingBusinessSetting,
        Conversation,
        ContactConsent,
        Session,
      ],
      'data',
    ),
    AiModule,
    WorkflowModule,
    MessageModule,
    ConversationModule,
    BusinessModule,
  ],
  controllers: [CallListsController, AiCallingController, AiCallingTwilioController, AiCallingVoiceController],
  providers: [
    AiCallingService,
    CallListsService,
    CallOutcomeService,
    CallRunnerService,
    DialerService,
    TwilioGatherService,
    MediaGatewayService,
    ProviderSettingsService,
    AiCallingLogService,
    // The speech provider. Swap Sarvam for another engine by binding a different SpeechFactory here.
    { provide: SPEECH_FACTORY, useValue: sarvamSpeech },
  ],
  exports: [AiCallingService, CallListsService, CallRunnerService, DialerService, AiCallingLogService],
})
export class AiCallingModule {}
