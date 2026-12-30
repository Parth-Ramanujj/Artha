import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** A second or third place where stock is kept. The main one needs no row: it holds what the others do not. */
@Entity('seller_warehouses')
@Index('IDX_seller_warehouses_business', ['businessId'])
export class SellerWarehouse {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 80 })
  name: string;

  @Column({ type: 'varchar', length: 10, nullable: true })
  pincode: string | null;

  @CreateDateColumn()
  createdAt: Date;
}

/** How much of a SKU's stock is in a warehouse other than the main one. */
@Entity('seller_warehouse_stock')
@Index('UQ_seller_warehouse_stock_warehouse_sku', ['warehouseId', 'skuId'], { unique: true })
@Index('IDX_seller_warehouse_stock_sku', ['skuId'])
export class SellerWarehouseStock {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 36 })
  warehouseId: string;

  @Column({ type: 'varchar', length: 36 })
  skuId: string;

  @Column({ type: 'integer', default: 0 })
  qty: number;

  @UpdateDateColumn()
  updatedAt: Date;
}
