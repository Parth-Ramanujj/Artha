import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Conversation } from './entities/conversation.entity';
import { Contact } from './entities/contact.entity';
import { CannedResponse } from './entities/canned-response.entity';
import { AssignmentRule } from './entities/assignment-rule.entity';
import { Notification } from './entities/notification.entity';
import { ContactSegment } from './entities/contact-segment.entity';
import { SlaPolicy } from './entities/sla-policy.entity';
import { SlaEvent } from './entities/sla-event.entity';
import { SlaTicket } from './entities/sla-ticket.entity';
import { ConversationService } from './conversation.service';
import { CannedResponseService } from './canned-response.service';
import { AssignmentRuleService } from './assignment-rule.service';
import { NotificationService } from './notification.service';
import { ContactSegmentService } from './contact-segment.service';
import { SlaService } from './sla.service';
import { Feedback } from './entities/feedback.entity';
import { FeedbackService } from './feedback.service';
import { FeedbackController } from './feedback.controller';
import { AdvisorAlertService } from './advisor-alert.service';
import { AdvisorAlertController } from './advisor-alert.controller';
import { AdvisorAlertConfig } from './entities/advisor-alert-config.entity';
import { FollowupRule } from './entities/followup-rule.entity';
import { FollowupAttempt } from './entities/followup-attempt.entity';
import { FollowupService } from './followup.service';
import { FollowupController } from './followup.controller';
import { ConversationController, ContactController, ExportController } from './conversation.controller';
import { CannedResponseController } from './canned-response.controller';
import { AssignmentRuleController } from './assignment-rule.controller';
import { NotificationController } from './notification.controller';
import { ContactSegmentController } from './contact-segment.controller';
import { SlaController } from './sla.controller';

import { Deal } from './entities/deal.entity';
import { DealService } from './deal.service';
import { DealController } from './deal.controller';
import { Reminder } from './entities/reminder.entity';
import { ReminderService } from './reminder.service';
import { ReminderController } from './reminder.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature(
      [
        Conversation,
        Contact,
        CannedResponse,
        AssignmentRule,
        Notification,
        ContactSegment,
        SlaPolicy,
        SlaEvent,
        SlaTicket,
        Feedback,
        FollowupRule,
        FollowupAttempt,
        AdvisorAlertConfig,
        Deal,
        Reminder,
      ],
      'data',
    ),
  ],
  controllers: [
    ConversationController,
    ContactController,
    ExportController,
    CannedResponseController,
    AssignmentRuleController,
    NotificationController,
    ContactSegmentController,
    SlaController,
    AdvisorAlertController,
    FeedbackController,
    FollowupController,
    DealController,
    ReminderController,
  ],
  providers: [
    ConversationService,
    CannedResponseService,
    AssignmentRuleService,
    NotificationService,
    ContactSegmentService,
    SlaService,
    AdvisorAlertService,
    FeedbackService,
    FollowupService,
    DealService,
    ReminderService,
  ],
  exports: [
    ConversationService,
    ContactSegmentService,
    NotificationService,
    AssignmentRuleService,
    SlaService,
    AdvisorAlertService,
    FeedbackService,
    FollowupService,
    DealService,
    ReminderService,
  ],
})
export class ConversationModule {}
