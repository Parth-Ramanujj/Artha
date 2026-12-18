import { WalletModule } from '../wallet/wallet.module';
import { MessageCostsModule } from '../message-costs/message-costs.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduledMessage } from './entities/scheduled-message.entity';
import { Campaign } from './entities/campaign.entity';
import { CampaignRecipient } from './entities/campaign-recipient.entity';
import { ContactConsent } from './entities/contact-consent.entity';
import { Template } from '../template/entities/template.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { ConversationModule } from '../conversation/conversation.module';
import { CampaignService } from './campaign.service';
import { ScheduledMessageController, CampaignController, ConsentController } from './campaign.controller';
import { CampaignAnalyticsController } from './campaign-analytics.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature(
      [ScheduledMessage, Campaign, CampaignRecipient, ContactConsent, Template, Conversation],
      'data',
    ),
    MessageCostsModule,
    WalletModule,
    ConversationModule,
  ],
  controllers: [ScheduledMessageController, CampaignController, ConsentController, CampaignAnalyticsController],
  providers: [CampaignService],
  exports: [CampaignService],
})
export class CampaignModule {}
