import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BusinessModule } from '../business/business.module';
import { ChatArchiveController } from './chat-archive.controller';
import { ChatArchiveService } from './chat-archive.service';
import { ChatArchiveMessage } from './entities/chat-archive-message.entity';
import { ChatArchive } from './entities/chat-archive.entity';

@Module({
  imports: [TypeOrmModule.forFeature([ChatArchive, ChatArchiveMessage], 'data'), BusinessModule],
  controllers: [ChatArchiveController],
  providers: [ChatArchiveService],
  exports: [ChatArchiveService],
})
export class ChatArchiveModule {}
