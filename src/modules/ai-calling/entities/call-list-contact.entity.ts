import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { dateColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

export const LIST_STATUSES = [
  'new',
  'calling',
  'no_answer',
  'interested',
  'callback',
  'not_interested',
  'wrong_number',
  'do_not_call',
] as const;
export type ListStatus = (typeof LIST_STATUSES)[number];

/** One person on a call list, with what came of the calls to them. */
@Entity('call_list_contacts')
@Index('UQ_call_list_contacts_number', ['listId', 'phone'], { unique: true })
@Index('IDX_call_list_contacts_business_phone', ['businessId', 'phone'])
@Index('IDX_call_list_contacts_list_status', ['listId', 'status'])
export class CallListContact {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 36 })
  listId: string;

  /** E.164. */
  @Column({ type: 'varchar', length: 20 })
  phone: string;

  @Column({ type: 'varchar', length: 120, nullable: true })
  name: string | null;

  /** Their business, e.g. "Hardware shop". */
  @Column({ type: 'varchar', length: 120, nullable: true })
  company: string | null;

  /** What their business does, from the uploaded file. */
  @Column({ type: 'varchar', length: 500, nullable: true })
  about: string | null;

  @Column({ type: 'varchar', length: 16, default: 'new' })
  status: ListStatus;

  @Column({ type: 'integer', nullable: true })
  score: number | null;

  @Column({ type: 'varchar', length: 10, nullable: true })
  temperature: string | null;

  /** The AI's summary of the last call, or the note written after a person's own call. */
  @Column({ type: 'text', nullable: true })
  lastSummary: string | null;

  @Column({ type: 'text', nullable: true })
  nextStep: string | null;

  /** Written by hand on the dashboard or the phone. */
  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ type: 'integer', default: 0 })
  calls: number;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  lastCallAt: Date | null;

  @Column({ type: 'varchar', length: 36, nullable: true })
  batchId: string | null;

  @Column({ type: 'varchar', length: 36, nullable: true })
  leadId: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
