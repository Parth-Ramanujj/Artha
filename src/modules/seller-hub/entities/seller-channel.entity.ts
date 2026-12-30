import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { jsonColumnType } from '../../../common/utils/column-types';
import type { ChannelStatus, ChecklistStep } from '../seller-platforms';

/** Where one business stands with one marketplace. */
@Entity('seller_channels')
@Index('UQ_seller_channels_business_platform', ['businessId', 'platformId'], { unique: true })
export class SellerChannel {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 40 })
  platformId: string;

  @Column({ type: 'varchar', length: 20, default: 'not_started' })
  status: ChannelStatus;

  /** YYYY-MM-DD */
  @Column({ type: 'varchar', length: 10, nullable: true })
  appliedOn: string | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  sellerId: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  contact: string | null;

  /** The seller panel of this business; null: the shared address of the marketplace. */
  @Column({ type: 'varchar', length: 500, nullable: true })
  panelUrl: string | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  /** The steps that are done; which steps there are follows from the marketplace. */
  @Column({ type: jsonColumnType() })
  doneSteps: ChecklistStep[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
