import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { jsonColumnType } from '../../../common/utils/column-types';

/** A photo of a product: a copy in our storage (`key`), or a link to one the seller hosts (`url`). */
export interface ProductImage {
  id: string;
  key: string | null;
  url: string | null;
  width: number;
  height: number;
  bytes: number;
  format: string;
  /** Percent of the border that is white or nearly white. */
  whitePct: number;
  alt: string | null;
}

/** What a business sells, once for every marketplace. What differs by size or colour is in SellerSku. */
@Entity('seller_products')
@Index('IDX_seller_products_business', ['businessId', 'status'])
export class SellerProduct {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  /** The seller's own category; a mapping turns it into the one of each marketplace. */
  @Column({ type: 'varchar', length: 80, nullable: true })
  category: string | null;

  @Column({ type: 'varchar', length: 60, nullable: true })
  brand: string | null;

  /** The title for marketplaces; without it they get the name. */
  @Column({ type: 'varchar', length: 200, nullable: true })
  title: string | null;

  @Column({ type: 'varchar', length: 2000, nullable: true })
  description: string | null;

  /** Separated by "|". */
  @Column({ type: 'varchar', length: 1500, nullable: true })
  bullets: string | null;

  /** Separated by commas. */
  @Column({ type: 'varchar', length: 500, nullable: true })
  keywords: string | null;

  /** 4 to 8 digits. */
  @Column({ type: 'varchar', length: 8, nullable: true })
  hsn: string | null;

  /** Percent. */
  @Column({ type: 'float', nullable: true })
  gstRate: number | null;

  @Column({ type: 'integer', nullable: true })
  weightG: number | null;

  @Column({ type: 'float', nullable: true })
  lengthCm: number | null;

  @Column({ type: 'float', nullable: true })
  widthCm: number | null;

  @Column({ type: 'float', nullable: true })
  heightCm: number | null;

  @Column({ type: 'varchar', length: 60, nullable: true })
  countryOfOrigin: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  material: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  care: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  manufacturer: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  packer: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  importer: string | null;

  @Column({ type: 'varchar', length: 14, nullable: true })
  fssaiNo: string | null;

  /** A product with a shelf life counts as food: it needs an FSSAI number. */
  @Column({ type: 'integer', nullable: true })
  shelfLifeDays: number | null;

  @Column({ type: 'varchar', length: 2000, nullable: true })
  sizeChart: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  videoUrl: string | null;

  /** In the order they are shown; the first one is the main photo. */
  @Column({ type: jsonColumnType() })
  images: ProductImage[];

  @Column({ type: 'varchar', length: 10, default: 'active' })
  status: 'active' | 'archived';

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
