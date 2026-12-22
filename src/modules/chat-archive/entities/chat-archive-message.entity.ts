import { Entity, Column, PrimaryGeneratedColumn, Index } from 'typeorm';
import { dateColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

@Entity('chat_archive_messages')
@Index('UQ_chat_archive_messages_seq', ['archiveId', 'seq'], { unique: true })
export class ChatArchiveMessage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  archiveId: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'integer' })
  seq: number;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  sentAt: Date | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  author: string | null;

  @Column({ type: 'text' })
  body: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  mediaName: string | null;

  @Column({ type: 'boolean', default: false })
  isSystem: boolean;
}
