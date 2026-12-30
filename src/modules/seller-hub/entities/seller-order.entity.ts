import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { dateColumnType, jsonColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';
import type { SellerAddress } from './seller-profile.entity';

export const ORDER_STATUSES = [
  'new',
  'accepted',
  'packed',
  'shipped',
  'delivered',
  'cancelled',
  'returned',
  'rto',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Pieces of one SKU from one place; null: the main warehouse. */
export interface Taken {
  warehouseId: string | null;
  qty: number;
}

/** Copied from the catalog when the order arrives: later edits must not change an old order. */
export interface OrderItem {
  sku: string;
  /** null: no such SKU in the catalog. */
  skuId: string | null;
  name: string;
  qty: number;
  /** For one piece, GST included. */
  pricePaise: number;
  category: string | null;
  hsn: string | null;
  gstRate: number | null;
  weightG: number | null;
  costPaise: number | null;
  /** Pieces taken from our stock when the order arrived, and not given back yet. */
  taken: Taken[];
}

export const RETURN_REASONS = [
  'size_fit',
  'damaged',
  'not_as_described',
  'wrong_item',
  'changed_mind',
  'quality',
  'buyer_not_available',
  'address_issue',
  'refused_at_door',
  'other',
] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];

/** What a paper shows of the seller, and nothing more: warehouse staff may print but not open the business details. */
export interface PrintedSeller {
  name: string | null;
  gstin: string | null;
  address: SellerAddress | null;
  state: string | null;
}

export interface ReturnRecord {
  kind: 'return' | 'rto';
  reason: ReturnReason;
  condition: 'good' | 'damaged';
  note: string | null;
  /** ISO time. */
  at: string;
}

/** Money the marketplace paid for the order. `ref` is one payment, so the same file twice counts once. */
export interface SettlementLine {
  ref: string;
  paise: number;
  /** YYYY-MM-DD */
  on: string | null;
}

export type SettlementState = 'matched' | 'short' | 'over';

/** An order from any marketplace, one the seller wrote down (platformId `direct`), or one of his Shopify store (`shopify`). */
@Entity('seller_orders')
@Index('UQ_seller_orders_business_platform_order', ['businessId', 'platformId', 'orderId'], { unique: true })
@Index('UQ_seller_orders_business_request', ['businessId', 'requestId'], { unique: true })
@Index('IDX_seller_orders_business_ordered', ['businessId', 'orderedAt'])
@Index('IDX_seller_orders_status_dispatch', ['status', 'dispatchBy'])
export class SellerOrder {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 40 })
  platformId: string;

  /** null: from a file or written down. */
  @Column({ type: 'varchar', length: 36, nullable: true })
  connectionId: string | null;

  /** From the form of an own sale, so that sending it twice saves it once. */
  @Column({ type: 'varchar', length: 36, nullable: true })
  requestId: string | null;

  /** The marketplace's own number. */
  @Column({ type: 'varchar', length: 80 })
  orderId: string;

  @Column({ type: 'varchar', length: 10, default: 'new' })
  status: OrderStatus;

  /** The status in the marketplace's own words. */
  @Column({ type: 'varchar', length: 60, nullable: true })
  rawStatus: string | null;

  @Column({ type: jsonColumnType() })
  items: OrderItem[];

  @Column({ type: 'integer' })
  totalPaise: number;

  @Column({ type: dateColumnType(), transformer: DateTransformer })
  orderedAt: Date;

  @Column({ type: dateColumnType(), transformer: DateTransformer })
  dispatchBy: Date;

  @Column({ type: 'varchar', length: 100, nullable: true })
  buyerName: string | null;

  @Column({ type: 'varchar', length: 60, nullable: true })
  buyerState: string | null;

  @Column({ type: 'varchar', length: 10, nullable: true })
  buyerPincode: string | null;

  @Column({ type: 'varchar', length: 60, nullable: true })
  awb: string | null;

  @Column({ type: 'varchar', length: 60, nullable: true })
  courier: string | null;

  /** Given once and never to another order. */
  @Column({ type: 'varchar', length: 16, nullable: true })
  invoiceNo: string | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  invoicedAt: Date | null;

  /** The seller as printed on the invoice: a later change of the business details does not change an old invoice. */
  @Column({ type: jsonColumnType(), nullable: true })
  invoiceSeller: PrintedSeller | null;

  @Column({ type: jsonColumnType(), nullable: true })
  returnRecord: ReturnRecord | null;

  /** From the fee rules on the day the order arrived, never calculated again; null: rules were missing. */
  @Column({ type: 'integer', nullable: true })
  expectedPayoutPaise: number | null;

  @Column({ type: jsonColumnType() })
  settlements: SettlementLine[];

  /** The sum of `settlements`; null: nothing was paid yet. */
  @Column({ type: 'integer', nullable: true })
  settledPaise: number | null;

  @Column({ type: 'varchar', length: 10, nullable: true })
  settlementState: SettlementState | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

/** The last invoice number of a business in a financial year ("26-27"). It only goes up. */
@Entity('seller_invoice_counters')
export class SellerInvoiceCounter {
  @PrimaryColumn({ type: 'varchar', length: 36 })
  businessId: string;

  @PrimaryColumn({ type: 'varchar', length: 5 })
  financialYear: string;

  @Column({ type: 'integer', default: 0 })
  last: number;
}
