import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** One thing that can be bought: a product in one size and colour. The same SKU code on every marketplace. */
@Entity('seller_skus')
@Index('UQ_seller_skus_business_sku', ['businessId', 'sku'], { unique: true })
@Index('IDX_seller_skus_product', ['productId'])
export class SellerSku {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 36 })
  productId: string;

  /** Never changed after it was made: marketplaces, orders and files find the product by it. */
  @Column({ type: 'varchar', length: 80 })
  sku: string;

  @Column({ type: 'varchar', length: 60, nullable: true })
  color: string | null;

  @Column({ type: 'varchar', length: 60, nullable: true })
  size: string | null;

  @Column({ type: 'varchar', length: 60, nullable: true })
  packSize: string | null;

  /** EAN, UPC or GTIN: 8, 12, 13 or 14 digits. */
  @Column({ type: 'varchar', length: 14, nullable: true })
  ean: string | null;

  @Column({ type: 'integer', nullable: true })
  mrpPaise: number | null;

  /** What the buyer pays, GST included. */
  @Column({ type: 'integer', nullable: true })
  pricePaise: number | null;

  /** What one piece costs the seller, without GST. */
  @Column({ type: 'integer', nullable: true })
  costPaise: number | null;

  /** All warehouses together. Changed only through SellerStockService. */
  @Column({ type: 'integer', default: 0 })
  stock: number;

  /** Warn when the stock falls to this; null: only when it is empty. */
  @Column({ type: 'integer', nullable: true })
  lowStockAt: number | null;

  @Column({ type: 'integer', default: 0 })
  sortOrder: number;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
