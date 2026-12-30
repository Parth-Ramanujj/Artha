import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { jsonColumnType } from '../../../common/utils/column-types';
import { secretTransformer } from '../../social-automation/entities/secret.transformer';
import type { Zone } from '../seller-rules';

export interface PricingSettings {
  targetMarginPct: number;
  minMarginPct: number;
  /** Suggested prices end in 9. */
  roundTo9: boolean;
  zone: Zone;
  tcsPct: number;
  tdsPct: number;
  /** The seller gets the GST on fees back as input credit. */
  claimFeeGst: boolean;
  /** Difference between the expected and the paid amount that is still "matched". */
  tolerancePaise: number;
  /** Marketplace id → its price as a multiple of the catalog price. */
  multipliers: Record<string, number>;
}

export const DEFAULT_PRICING: PricingSettings = {
  targetMarginPct: 20,
  minMarginPct: 5,
  roundTo9: true,
  zone: 'national',
  tcsPct: 0.5,
  tdsPct: 0.1,
  claimFeeGst: true,
  tolerancePaise: 500,
  multipliers: {},
};

/** The settings of one business. No row yet means the defaults. */
@Entity('seller_settings')
export class SellerSettings {
  @PrimaryColumn({ type: 'varchar', length: 36 })
  businessId: string;

  /** Only what differs from DEFAULT_PRICING. */
  @Column({ type: jsonColumnType() })
  pricing: Partial<PricingSettings>;

  @Column({ type: 'text', nullable: true, select: false, transformer: secretTransformer })
  telegramToken: string | null;

  @Column({ type: 'varchar', length: 60, nullable: true })
  telegramChatId: string | null;

  /** Often holds a secret of its own, so it is kept like one. */
  @Column({ type: 'text', nullable: true, select: false, transformer: secretTransformer })
  webhookUrl: string | null;

  @Column({ type: 'text', nullable: true, select: false, transformer: secretTransformer })
  webhookSecret: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  alertEmail: string | null;

  /** False until the first Telegram message, which sums up what is open. */
  @Column({ type: 'boolean', default: false })
  telegramStarted: boolean;

  @UpdateDateColumn()
  updatedAt: Date;
}
