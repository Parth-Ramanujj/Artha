import { Entity, Column, PrimaryColumn, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';
import { dateColumnType, jsonColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

/**
 * One agent hired for one customer business. Its id is the id of the API key it issued: that key's
 * expiry is what actually stops the agent, so the two always change together.
 */
@Entity('workforce_hires')
@Index('UQ_workforce_hires_partner_request', ['partnerId', 'requestId'], { unique: true })
@Index('IDX_workforce_hires_customer_agent', ['customerBusinessId', 'agentId'])
export class WorkforceHire {
  @PrimaryColumn({ type: 'varchar', length: 36 })
  id: string;

  /** Who sold it: a partner id, or null when the super admin hired it directly. */
  @Index()
  @Column({ type: 'varchar', length: 36, nullable: true })
  partnerId: string | null;

  @Index()
  @Column({ type: 'varchar', length: 36 })
  customerBusinessId: string;

  @Column({ type: 'varchar', length: 20 })
  agentId: string;

  @Column({ type: 'varchar', length: 12 })
  keyPrefix: string;

  @Column({ type: 'integer' })
  days: number;

  /** What the customer pays for the period (admin hires) — informational, in rupees. */
  @Column({ type: 'integer', default: 0 })
  price: number;

  @Column({ type: 'integer', default: 0 })
  setupFee: number;

  /** What the partner's wallet was charged for the period, in rupees (0 for admin hires). */
  @Column({ type: 'integer', default: 0 })
  wholesaleCharged: number;

  @Column({ type: dateColumnType(), transformer: DateTransformer })
  startsAt: Date;

  @Column({ type: dateColumnType(), transformer: DateTransformer })
  endsAt: Date;

  /** Set when the hire was stopped; its key is revoked and cannot come back. */
  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  stoppedAt: Date | null;

  /** The caller's own id for this hire request: sending it again returns this hire instead of a second one. */
  @Column({ type: 'varchar', length: 100, nullable: true })
  requestId: string | null;

  /** How the hire was sold: purchase, growth_plan, admin (by a partner's staff) or direct (by the super admin). */
  @Column({ type: 'varchar', length: 20, default: 'direct' })
  source: string;

  /** The partner's own limits, e.g. {"dailyLeads":25,"callMinutes":300}. Enforced: they tighten the caps (capsFor). */
  @Column({ type: jsonColumnType(), nullable: true })
  limits: Record<string, number> | null;

  /** Usage caps the super admin set for this one hire, over the partner's and the price list's. Enforced. */
  @Column({ type: jsonColumnType(), nullable: true })
  adminLimits: Record<string, number> | null;

  @CreateDateColumn()
  createdAt: Date;

  @Index('IDX_workforce_hires_updated')
  @UpdateDateColumn()
  updatedAt: Date;
}
