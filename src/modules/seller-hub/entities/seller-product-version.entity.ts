import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { jsonColumnType } from '../../../common/utils/column-types';
import type { SellerProduct } from './seller-product.entity';
import type { SellerSku } from './seller-sku.entity';

export interface ProductSnapshot {
  product: Omit<SellerProduct, 'id' | 'businessId' | 'createdAt' | 'updatedAt'>;
  /** Without the stock: going back must not bring back pieces that were sold. */
  skus: Omit<SellerSku, 'businessId' | 'productId' | 'stock' | 'createdAt' | 'updatedAt'>[];
}

export const VERSION_REASONS = ['edit', 'grid', 'import', 'ai', 'photos', 'status', 'restore'] as const;
export type VersionReason = (typeof VERSION_REASONS)[number];

/** How a product was before a change. Keeps 20 of one product, 20 more of its photos, and 5,000 of one business. */
@Entity('seller_product_versions')
@Index('IDX_seller_product_versions_product', ['productId', 'createdAt'])
@Index('IDX_seller_product_versions_business', ['businessId', 'createdAt'])
export class SellerProductVersion {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 36 })
  productId: string;

  /** What the change after it was. */
  @Column({ type: 'varchar', length: 10 })
  reason: VersionReason;

  @Column({ type: 'varchar', length: 100, nullable: true })
  changedBy: string | null;

  @Column({ type: jsonColumnType() })
  snapshot: ProductSnapshot;

  @CreateDateColumn()
  createdAt: Date;
}
