import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { dateColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

export const ALERT_LEVELS = ['info', 'warning', 'error'] as const;
export type AlertLevel = (typeof ALERT_LEVELS)[number];

/** Something the seller should look at, raised once per key. The newest 1,000 of a business are kept. */
@Entity('seller_alerts')
@Index('UQ_seller_alerts_business_key', ['businessId', 'dedupeKey'], { unique: true })
@Index('IDX_seller_alerts_business_created', ['businessId', 'createdAt'])
@Index('IDX_seller_alerts_sent', ['sentAt'])
export class SellerAlert {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 160 })
  dedupeKey: string;

  @Column({ type: 'varchar', length: 10 })
  level: AlertLevel;

  @Column({ type: 'varchar', length: 300 })
  text: string;

  /** The tab of the Seller Hub that fixes it, with what to open there: `orders?q=OD123`. */
  @Column({ type: 'varchar', length: 200, nullable: true })
  link: string | null;

  /** When it went to Telegram, the webhook and email; null: not yet. */
  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  sentAt: Date | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  readAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}
