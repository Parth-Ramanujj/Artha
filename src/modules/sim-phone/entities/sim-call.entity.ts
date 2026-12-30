import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { dateColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';
import type { AiCallOutcome } from '../../ai-calling/entities/ai-call.entity';

export type SimCallStatus = 'requested' | 'dialing' | 'ringing' | 'active' | 'holding' | 'ended';
export const SIM_CALL_OUTCOMES = ['answered', 'missed', 'rejected', 'no_answer', 'busy', 'failed'] as const;
export type SimCallOutcome = (typeof SIM_CALL_OUTCOMES)[number];

/** One call on a paired phone's SIM: started from Artha, dialled by hand on the phone, or received. */
@Entity('sim_calls')
@Index('IDX_sim_calls_business_created', ['businessId', 'createdAt'])
@Index('UQ_sim_calls_device', ['phoneId', 'deviceCallId'], { unique: true })
export class SimCall {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 36 })
  phoneId: string;

  /** The phone's own id for the call; empty until the phone reports it. */
  @Column({ type: 'varchar', length: 64, nullable: true })
  deviceCallId: string | null;

  @Column({ type: 'varchar', length: 3 })
  direction: 'in' | 'out';

  /** E.164 where the number can be read that way; '' when the caller hides it. */
  @Column({ type: 'varchar', length: 20 })
  number: string;

  @Column({ type: 'varchar', length: 200, nullable: true })
  contactName: string | null;

  @Column({ type: 'integer', nullable: true })
  simSlot: number | null;

  @Column({ type: 'varchar', length: 10 })
  status: SimCallStatus;

  @Column({ type: 'varchar', length: 10, nullable: true })
  outcome: SimCallOutcome | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  error: string | null;

  @Column({ type: dateColumnType(), transformer: DateTransformer })
  startedAt: Date;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  answeredAt: Date | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  endedAt: Date | null;

  @Column({ type: 'integer', default: 0 })
  durationSeconds: number;

  /** Placed by AI Calling: Artha talks, not a person. */
  @Column({ type: 'boolean', default: false })
  automatic: boolean;

  /** What came of the call, written down by a person. For Artha's own calls the AI call has it, unless corrected here. */
  @Column({ type: 'varchar', length: 20, nullable: true })
  reply: AiCallOutcome | null;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  note: string | null;

  @Column({ type: 'varchar', length: 36, nullable: true })
  leadId: string | null;

  /** The API key that asked for it; empty for a received call and one dialled on the phone. */
  @Column({ type: 'varchar', length: 36, nullable: true })
  requestedBy: string | null;

  @CreateDateColumn()
  createdAt: Date;
}
