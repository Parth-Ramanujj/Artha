import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MessageService } from './message.service';
import { BulkMessageService } from './bulk-message.service';
import { MessageTypeBackfillService } from './message-type-backfill.service';
import { PendingMessageReaperService } from './pending-message-reaper.service';
import { MessageMediaRetentionService } from './message-media-retention.service';
import { MessageController } from './message.controller';
import { SessionModule } from '../session/session.module';
import { CampaignModule } from '../campaign/campaign.module';
import { TemplateModule } from '../template/template.module';
import { Message } from './entities/message.entity';
import { MessageBatch } from './entities/message-batch.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Message, MessageBatch], 'data'), SessionModule, TemplateModule, CampaignModule],
  controllers: [MessageController],
  providers: [
    MessageService,
    BulkMessageService,
    MessageTypeBackfillService,
    PendingMessageReaperService,
    MessageMediaRetentionService,
  ],
  exports: [MessageService, BulkMessageService],
})
export class MessageModule {}
