import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';
import { dateColumnType, jsonColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

export enum DealStage {
  LEAD = 'lead',
  CONTACTED = 'contacted',
  QUALIFIED = 'qualified',
  PROPOSAL = 'proposal',
  NEGOTIATION = 'negotiation',
  WON = 'won',
  LOST = 'lost',
}

export enum DealPriority {
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high',
}

@Entity('deals')
export class Deal {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 255 })
  title: string;

  @Column({ type: 'varchar', length: 255 })
  contactName: string;

  @Column({ type: 'varchar', length: 50 })
  contactPhone: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  company: string | null;

  /** YYYY-MM-DD as text: a calendar day, so no time zone can move it. */
  @Column({ type: 'varchar', length: 10, nullable: true })
  expectedCloseDate: string | null;

  @Column({ type: 'float', default: 0 })
  amount: number;

  @Index()
  @Column({ type: 'varchar', length: 50, default: DealStage.LEAD })
  stage: DealStage;

  /** When the deal entered its current stage; null on deals created before this column (treated as long ago). */
  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  stageChangedAt: Date | null;

  @Column({ type: 'varchar', length: 20, default: DealPriority.MEDIUM })
  priority: DealPriority;

  @Index()
  @Column({ type: 'varchar', length: 36, nullable: true })
  contactId: string | null;

  @Index()
  @Column({ type: 'varchar', length: 36, nullable: true })
  conversationId: string | null;

  @Column({ type: 'varchar', length: 100, default: 'Unassigned' })
  assignedTo: string;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ type: jsonColumnType(), nullable: true })
  tags: string[] | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
