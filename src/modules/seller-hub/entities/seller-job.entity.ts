import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { dateColumnType, jsonColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

export const JOB_TYPES = ['push_stock', 'push_price', 'pull_orders'] as const;
export type JobType = (typeof JOB_TYPES)[number];
export const JOB_STATUSES = ['queued', 'running', 'done', 'dead', 'cancelled'] as const;
/** dead: gave up; it runs again only when a person says so. */
export type JobStatus = (typeof JOB_STATUSES)[number];

/** A piece of work for one connection. The newest 3,000 of a business are kept. */
@Entity('seller_jobs')
@Index('UQ_seller_jobs_queued_key', ['queuedKey'], { unique: true })
@Index('IDX_seller_jobs_status_next', ['status', 'nextRunAt'])
@Index('IDX_seller_jobs_business_created', ['businessId', 'createdAt'])
export class SellerJob {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 36 })
  connectionId: string;

  @Column({ type: 'varchar', length: 20 })
  type: JobType;

  /** One key waits once: a newer value replaces the payload of the older one. Null once it ran; `stopped:…` after it gave up or was cancelled. */
  @Column({ type: 'varchar', length: 160, nullable: true })
  queuedKey: string | null;

  @Column({ type: jsonColumnType() })
  payload: Record<string, unknown>;

  @Column({ type: 'varchar', length: 10, default: 'queued' })
  status: JobStatus;

  @Column({ type: 'integer', default: 0 })
  attempts: number;

  @Column({ type: 'integer', default: 6 })
  maxAttempts: number;

  @Column({ type: dateColumnType(), transformer: DateTransformer })
  nextRunAt: Date;

  @Column({ type: 'varchar', length: 300, nullable: true })
  lastError: string | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  finishedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

/** A call to a marketplace: never its headers, body or query. The newest 2,000 of a business are kept. */
@Entity('seller_calls')
@Index('IDX_seller_calls_business_created', ['businessId', 'createdAt'])
export class SellerCall {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 36 })
  connectionId: string;

  @Column({ type: 'varchar', length: 10 })
  method: string;

  @Column({ type: 'varchar', length: 300 })
  url: string;

  /** null: no answer. */
  @Column({ type: 'integer', nullable: true })
  status: number | null;

  @Column({ type: 'integer' })
  durationMs: number;

  @Column({ type: 'varchar', length: 100, nullable: true })
  requestId: string | null;

  @CreateDateColumn()
  createdAt: Date;
}
