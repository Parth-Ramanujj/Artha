import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { dateColumnType, jsonColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';
import type { Fingerprint } from '../scraper-adaptive';

export const SCRAPE_KINDS = [
  'scrape',
  'crawl',
  'batch',
  'search',
  'map',
  'agent',
  'research',
  'table',
  'auto',
  'profile',
] as const;
export type ScrapeKind = (typeof SCRAPE_KINDS)[number];
/** interrupted: the server restarted while it ran; what it had saved is kept. */
export type ScrapeStatus = 'running' | 'done' | 'failed' | 'stopped' | 'interrupted';

/** One run of the scraper: a single page, a crawl, a list of URLs, a search, a site map or an AI browser task. */
@Entity('scrape_jobs')
@Index(['businessId', 'createdAt'])
export class ScrapeJob {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 10 })
  kind: ScrapeKind;

  /** What was asked for (URL or query, shown in History). */
  @Column({ type: 'varchar', length: 500 })
  target: string;

  /** The request, so a run can be continued; typed text and webhook are encrypted or masked (scraper-secrets.ts). */
  @Column({ type: jsonColumnType() })
  input: Record<string, unknown>;

  @Column({ type: 'varchar', length: 12, default: 'running' })
  status: ScrapeStatus;

  @Column({ type: 'varchar', length: 300, default: '' })
  progress: string;

  /** Pages known so far (queued + done). */
  @Column({ type: 'integer', default: 0 })
  found: number;

  @Column({ type: 'integer', default: 0 })
  done: number;

  @Column({ type: 'integer', default: 0 })
  failed: number;

  /** Map: the URL list. Agent: its answer and the steps it took. Research: the report and its sources. */
  @Column({ type: jsonColumnType(), nullable: true })
  result: Record<string, unknown> | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  error: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  finishedAt: Date | null;
}

/** One page a job read. */
@Entity('scrape_pages')
@Index(['jobId'])
export class ScrapePage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  jobId: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 2000 })
  url: string;

  /** HTTP status; 0 when the page could not be fetched at all. */
  @Column({ type: 'integer', default: 0 })
  status: number;

  /** http, browser or reader: which engine got it. */
  @Column({ type: 'varchar', length: 10, default: '' })
  engine: string;

  @Column({ type: 'varchar', length: 500, default: '' })
  title: string;

  @Column({ type: 'text', default: '' })
  markdown: string;

  /** Everything else read from the page: metadata, links, contacts, structured data, fields, AI extract. */
  @Column({ type: jsonColumnType() })
  data: Record<string, unknown>;

  @Column({ type: 'varchar', length: 500, nullable: true })
  error: string | null;

  @CreateDateColumn()
  createdAt: Date;
}

/** What a selector's element looked like the last time it matched on a site, to find it again after a redesign. */
@Entity('scrape_fingerprints')
@Index(['businessId', 'host', 'selector'], { unique: true })
export class ScrapeFingerprint {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 255 })
  host: string;

  @Column({ type: 'varchar', length: 300 })
  selector: string;

  @Column({ type: jsonColumnType() })
  fingerprint: Fingerprint;

  @UpdateDateColumn()
  updatedAt: Date;
}
