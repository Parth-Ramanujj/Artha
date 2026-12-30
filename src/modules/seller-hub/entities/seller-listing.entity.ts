import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { dateColumnType, jsonColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

/** One column of a marketplace's upload file, and what goes in it. */
export interface MappingColumn {
  /** The heading exactly as the marketplace writes it. */
  name: string;
  /** A field of the catalog (LISTING_FIELDS in listings/listing-fields.ts); null: always `fixed`. */
  field: string | null;
  /** Used without a field, and where the field is empty. */
  fixed: string | null;
  required: boolean;
  /** Our word → the marketplace's word, compared without case. */
  values: Record<string, string>;
}

/** How one business's catalog becomes one marketplace's file. */
@Entity('seller_mappings')
@Index('UQ_seller_mappings_business_platform', ['businessId', 'platformId'], { unique: true })
export class SellerMapping {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 40 })
  platformId: string;

  /** Our category → the marketplace's. */
  @Column({ type: jsonColumnType() })
  categories: Record<string, string>;

  /** Empty: the standard columns. */
  @Column({ type: jsonColumnType() })
  columns: MappingColumn[];

  /** Where the headings are in the marketplace's own file, once it was read. */
  @Column({ type: 'varchar', length: 100, nullable: true })
  sheetName: string | null;

  @Column({ type: 'integer', nullable: true })
  headerRow: number | null;

  @UpdateDateColumn()
  updatedAt: Date;
}

export const LISTING_STATUSES = ['draft', 'submitted', 'live', 'rejected'] as const;
export type ListingStatus = (typeof LISTING_STATUSES)[number];

/** One SKU on one marketplace. No row yet means "draft". */
@Entity('seller_listings')
@Index('UQ_seller_listings_business_platform_sku', ['businessId', 'platformId', 'skuId'], { unique: true })
@Index('IDX_seller_listings_sku', ['skuId'])
export class SellerListing {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 40 })
  platformId: string;

  @Column({ type: 'varchar', length: 36 })
  skuId: string;

  @Column({ type: 'varchar', length: 10, default: 'draft' })
  status: ListingStatus;

  /** Why it is a draft or was rejected. */
  @Column({ type: 'varchar', length: 500, nullable: true })
  reason: string | null;

  /** For this marketplace only; null: the catalog's. */
  @Column({ type: 'varchar', length: 250, nullable: true })
  title: string | null;

  @Column({ type: 'integer', nullable: true })
  pricePaise: number | null;

  /** ASIN, FSN, Etsy listing id. */
  @Column({ type: 'varchar', length: 80, nullable: true })
  channelListingId: string | null;

  /** Out of stock on the marketplace, set by the stock sync. */
  @Column({ type: 'boolean', default: false })
  paused: boolean;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  submittedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
