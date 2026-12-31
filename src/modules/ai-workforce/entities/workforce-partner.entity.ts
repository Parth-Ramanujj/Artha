import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';
import { jsonColumnType } from '../../../common/utils/column-types';

/**
 * A reseller: a business that buys agents at wholesale from its prepaid wallet and hires them for its
 * own customers through the partner API. Every limit here is live — the super admin can change it any time.
 */
@Entity('workforce_partners')
export class WorkforcePartner {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** The partner's own business: its wallet pays for hires, its API keys call the partner API. */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  @Column({ type: 'varchar', length: 150, nullable: true })
  contact: string | null;

  /** How many customers the partner may create. */
  @Column({ type: 'integer', default: 10 })
  maxCustomers: number;

  /** Percent below retail the partner pays, for agents without a fixed price below. */
  @Column({ type: 'integer', default: 40 })
  discountPct: number;

  /** Fixed monthly wholesale price per agent id, overriding the discount. */
  @Column({ type: jsonColumnType(), nullable: true })
  agentPrices: Record<string, number> | null;

  /** Agent ids the partner may sell; null = all agents. */
  @Column({ type: jsonColumnType(), nullable: true })
  allowedAgents: string[] | null;

  /** Usage caps per agent id for this partner's hires, e.g. {"sales":{"dailyLeads":50}}; over the price list's. */
  @Column({ type: jsonColumnType(), nullable: true })
  agentLimits: Record<string, Partial<Record<string, number>>> | null;

  /** Off = the partner API refuses new customers, hires and renewals (running hires keep working). */
  @Column({ type: 'boolean', default: true })
  isActive: boolean;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
