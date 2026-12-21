import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, Index } from 'typeorm';
import { dateColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

const date = { type: dateColumnType(), transformer: DateTransformer } as const;
const maybeDate = { ...date, nullable: true } as const;

/** One stretch of work on a chat under an SLA policy: from the customer's message until the chat is closed. */
@Entity('sla_tickets')
export class SlaTicket {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 36 })
  sessionId: string;

  @Column({ type: 'varchar', length: 36 })
  conversationId: string;

  /** The conversation id while the ticket is open, so a chat never has two open tickets. */
  @Index('UQ_sla_tickets_openKey', { unique: true })
  @Column({ type: 'varchar', length: 36, nullable: true })
  openKey: string | null;

  @Column({ type: 'varchar', length: 36 })
  policyId: string;

  /** Copied from the policy, so a later edit does not change a running ticket. */
  @Column({ type: 'varchar', length: 100 })
  policyName: string;

  @Column({ type: 'integer' })
  firstResponseMinutes: number;

  @Column({ type: 'integer' })
  resolutionMinutes: number;

  @Column(date)
  startedAt: Date;

  @Column(date)
  firstResponseDueAt: Date;

  @Column(date)
  resolutionDueAt: Date;

  @Column(maybeDate)
  firstRespondedAt: Date | null;

  @Column(maybeDate)
  resolvedAt: Date | null;

  @Column(maybeDate)
  firstResponseBreachedAt: Date | null;

  @Column(maybeDate)
  resolutionBreachedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}
