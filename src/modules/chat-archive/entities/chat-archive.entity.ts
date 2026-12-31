import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, Index } from 'typeorm';
import { dateColumnType, jsonColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

@Entity('chat_archives')
@Index('IDX_chat_archives_business_last', ['businessId', 'lastAt'])
export class ChatArchive {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 200 })
  chatName: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  phone: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  myName: string | null;

  @Column({ type: 'varchar', length: 255 })
  fileName: string;

  @Column({ type: 'integer' })
  messageCount: number;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  firstAt: Date | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  lastAt: Date | null;

  @Column({ type: jsonColumnType() })
  authors: string[];

  @CreateDateColumn()
  createdAt: Date;
}
