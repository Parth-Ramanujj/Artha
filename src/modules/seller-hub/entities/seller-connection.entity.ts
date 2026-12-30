import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { dateColumnType, jsonColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';
import { secretTransformer } from '../../social-automation/entities/secret.transformer';

export const CONNECTION_STATUSES = ['new', 'ok', 'error', 'off'] as const;
/** new: never checked. ok: the last check worked. error: it did not. off: switched off by the seller. */
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

/** One seller account on one marketplace; a business can have several of the same marketplace. */
@Entity('seller_connections')
@Index('IDX_seller_connections_business_platform', ['businessId', 'platformId'])
export class SellerConnection {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 40 })
  platformId: string;

  /** Which adapter talks to it: the marketplace's own, or `sandbox`. */
  @Column({ type: 'varchar', length: 20 })
  adapter: string;

  @Column({ type: 'varchar', length: 80 })
  label: string;

  /** Nothing secret: shown in the dashboard. */
  @Column({ type: jsonColumnType() })
  config: Record<string, string>;

  /** JSON of the secret fields, encrypted. Never leaves the server. */
  @Column({ type: 'text', nullable: true, select: false, transformer: secretTransformer })
  secrets: string | null;

  /** Pieces kept back from this marketplace. */
  @Column({ type: 'integer', default: 0 })
  buffer: number;

  @Column({ type: 'varchar', length: 10, default: 'new' })
  status: ConnectionStatus;

  @Column({ type: 'varchar', length: 300, nullable: true })
  lastError: string | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  lastCheckAt: Date | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  lastSyncAt: Date | null;

  /** Orders up to this moment were read. */
  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  ordersReadUntil: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

/** What one connection was last told about one SKU, so that only a difference is sent. */
@Entity('seller_sync_states')
@Index('UQ_seller_sync_states_connection_sku', ['connectionId', 'skuId'], { unique: true })
export class SellerSyncState {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 36 })
  connectionId: string;

  @Column({ type: 'varchar', length: 36 })
  skuId: string;

  @Column({ type: 'integer', nullable: true })
  qty: number | null;

  @Column({ type: 'integer', nullable: true })
  pricePaise: number | null;

  @UpdateDateColumn()
  updatedAt: Date;
}
