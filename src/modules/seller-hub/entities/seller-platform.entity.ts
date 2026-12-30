import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { jsonColumnType } from '../../../common/utils/column-types';
import type { Capability, PlatformCategory, PlatformMode, PlatformRequirement } from '../seller-platforms';
import type { FeeRule, ImageRules, ListingRules } from '../seller-rules';

/** A marketplace a business can apply to: one list for the whole server, kept by the super admin. */
@Entity('seller_platforms')
export class SellerPlatform {
  @PrimaryColumn({ type: 'varchar', length: 40 })
  id: string;

  @Column({ type: 'varchar', length: 80 })
  name: string;

  @Column({ type: 'varchar', length: 20 })
  category: PlatformCategory;

  @Column({ type: 'boolean', default: false })
  needsApproval: boolean;

  /** The ways a listing gets there; the first one is the main way. */
  @Column({ type: jsonColumnType() })
  modes: PlatformMode[];

  @Column({ type: jsonColumnType() })
  capabilities: Capability[];

  @Column({ type: 'text' })
  apiNote: string;

  @Column({ type: jsonColumnType() })
  requirements: PlatformRequirement[];

  @Column({ type: 'text' })
  feeNotes: string;

  @Column({ type: jsonColumnType() })
  feeRules: FeeRule[];

  /** GST the marketplace adds to its own fees, in percent. */
  @Column({ type: 'float', default: 18 })
  gstOnFeesPct: number;

  /** Only what differs from DEFAULT_LISTING_RULES. */
  @Column({ type: jsonColumnType() })
  listingRules: Partial<ListingRules>;

  /** Only what differs from DEFAULT_IMAGE_RULES. */
  @Column({ type: jsonColumnType() })
  imageRules: Partial<ImageRules>;

  /** Hours from the order to the handover to the courier. */
  @Column({ type: 'integer', default: 48 })
  dispatchSlaHours: number;

  @Column({ type: 'varchar', length: 500, nullable: true })
  signupUrl: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  panelUrl: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  feeSourceUrl: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  docsSourceUrl: string | null;

  /** YYYY-MM-DD */
  @Column({ type: 'varchar', length: 10 })
  lastVerifiedAt: string;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;

  @Column({ type: 'integer', default: 0 })
  sortOrder: number;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
