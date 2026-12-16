import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiModule } from '../ai/ai.module';
import { ConversationModule } from '../conversation/conversation.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { WebhookModule } from '../webhook/webhook.module';
import { MessageModule } from '../message/message.module';
import { Session } from '../session/entities/session.entity';
import { BusinessModule } from '../business/business.module';
import { IntegrationModule } from '../integrations/integration.module';
import { SocialAutomationController } from './controllers/social-automation.controller';
import { SocialWebhookController } from './controllers/social-webhook.controller';
import { MetaAdsController } from './controllers/meta-ads.controller';
import { MetaAdsAccount } from './entities/meta-ads.entity';
import { MetaAdsService } from './meta-ads.service';
import {
  SocialAccount,
  SocialAccountStat,
  SocialCommentLog,
  SocialDmThread,
  SocialEvent,
  SocialHashtagSearch,
  SocialMediaInsight,
  SocialCommentRule,
  SocialMessage,
  SocialPost,
  SocialReport,
  SocialContentPlan,
} from './entities/social-automation.entity';
import { MetaGraphService } from './services/meta-graph.service';
import { SocialYoutubeService } from './services/social-youtube.service';
import { SocialAutomationService } from './social-automation.service';
import { SocialInboxService } from './social-inbox.service';
import { SocialEventQueueService } from './social-event-queue.service';
import { SocialSafetyService } from './social-safety.service';
import { SocialAnalyticsService } from './social-analytics.service';
import { SocialReportsService } from './social-reports.service';
import { SocialContentService } from './social-content.service';
import { SocialApprovalService } from './social-approval.service';
import { SocialAlertService } from './social-alert.service';
import { SocialCommentAgentService } from './social-comment-agent.service';
import { SocialDmAgentService } from './social-dm-agent.service';
import { SocialGrowthService } from './social-growth.service';
import { SocialAiMediaService } from './social-ai-media.service';
import { YoutubeStudioService } from './youtube-studio.service';
import { YoutubeStudioController } from './controllers/youtube-studio.controller';

/**
 * Social Media Automation Module
 * Enables automated scheduled posting to Instagram & Facebook (Meta Graph API)
 * and intelligent auto-replying & auto-liking of comments via webhooks or AI.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature(
      [
        SocialAccount,
        SocialPost,
        SocialCommentRule,
        SocialCommentLog,
        SocialDmThread,
        SocialEvent,
        SocialHashtagSearch,
        SocialMessage,
        SocialAccountStat,
        SocialMediaInsight,
        SocialReport,
        SocialContentPlan,
        Session,
        MetaAdsAccount,
      ],
      'data',
    ),
    BusinessModule,
    IntegrationModule,
    AiModule,
    ConversationModule,
    WorkflowModule,
    WebhookModule,
    MessageModule,
  ],
  controllers: [SocialAutomationController, SocialWebhookController, MetaAdsController, YoutubeStudioController],
  providers: [
    SocialEventQueueService,
    SocialAutomationService,
    MetaGraphService,
    SocialSafetyService,
    SocialAnalyticsService,
    SocialReportsService,
    SocialContentService,
    SocialApprovalService,
    SocialAlertService,
    SocialCommentAgentService,
    SocialDmAgentService,
    SocialGrowthService,
    SocialInboxService,
    SocialYoutubeService,
    MetaAdsService,
    YoutubeStudioService,
    SocialAiMediaService,
  ],
  exports: [SocialAutomationService, MetaGraphService],
})
export class SocialAutomationModule {}
