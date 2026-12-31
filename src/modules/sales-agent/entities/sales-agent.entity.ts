import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';
import { dateColumnType, jsonColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

export type SalesChannelName = 'whatsapp' | 'email';

export interface SalesPersona {
  name: string;
  company: string;
  role: string;
  tone: string;
  website: string;
}

export interface SalesProduct {
  name: string;
  description: string;
  pricing: string;
  benefits: string[];
  /** What a "yes" looks like: book_call, start_trial, reply. */
  goal: string;
  bookingUrl: string;
  /** Owner-written answers to common objections, keyed by a short trigger word. */
  objectionResponses: Record<string, string>;
}

export interface SalesIcp {
  industries: string[];
  titles: string[];
  geography: string[];
}

export interface SalesWhatsAppSettings {
  enabled: boolean;
  sessionId: string;
  maxDailySends: number;
  optOutLine: string;
  /** Prepended to local numbers from listings, e.g. 91. */
  defaultCountryCode: string;
  /**
   * The Meta-approved template a first message goes out as on the official Cloud API, where free text
   * reaches only someone who wrote in the last 24 hours. "{{name}}" in a value is the lead's name.
   */
  template?: SalesWhatsAppTemplate | null;
}

export interface SalesWhatsAppTemplate {
  name: string;
  language: string;
  params: string[];
}

export interface SalesEmailSettings {
  enabled: boolean;
  /** An EMAIL_SMTP (its login also reads replies over IMAP), EMAIL_BREVO or GOOGLE_GMAIL integration. */
  integrationId: string;
  imapHost: string;
  imapPort: number;
  maxDailySends: number;
  /** 0: no hourly limit. A test mailbox (the partner's Brevo account) sends only a few an hour. */
  maxHourlySends?: number;
  optOutLine: string;
  postalAddress: string;
}

export interface SalesSchedule {
  heartbeatMinutes: number;
  quietStart: string;
  quietEnd: string;
  timezone: string;
}

/** One sales agent per business: who it is, what it sells, who to, and over which channels. */
@Entity('sales_agent_configs')
export class SalesAgentConfig {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'boolean', default: false })
  enabled: boolean;

  /** Every outgoing message waits in the outbox for a human unless this is off (autopilot). */
  @Column({ type: 'boolean', default: true })
  requireApproval: boolean;

  /** Kill switch: nothing leaves the outbox while set. */
  @Column({ type: 'boolean', default: false })
  sendingPaused: boolean;

  @Column({ type: jsonColumnType() })
  persona: SalesPersona;

  @Column({ type: jsonColumnType() })
  product: SalesProduct;

  @Column({ type: jsonColumnType() })
  icp: SalesIcp;

  @Column({ type: jsonColumnType() })
  whatsapp: SalesWhatsAppSettings;

  @Column({ type: jsonColumnType() })
  email: SalesEmailSettings;

  @Column({ type: jsonColumnType() })
  schedule: SalesSchedule;

  /** Lead autopilot settings; owned and validated by ai-workforce/pipeline-rules (cleanPipeline). */
  @Column({ type: jsonColumnType(), nullable: true })
  pipeline: Record<string, unknown> | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  lastCycleAt: Date | null;

  @UpdateDateColumn()
  updatedAt: Date;
}

export interface CompanySignal {
  code: string;
  detail: string;
}

@Entity('sales_agent_companies')
@Index(['businessId'])
export class SalesCompany {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 200 })
  name: string;

  @Column({ type: 'varchar', length: 200, default: '' })
  domain: string;

  @Column({ type: 'varchar', length: 300, default: '' })
  website: string;

  @Column({ type: 'varchar', length: 40, default: '' })
  phone: string;

  @Column({ type: 'varchar', length: 100, default: '' })
  industry: string;

  @Column({ type: 'varchar', length: 200, default: '' })
  location: string;

  /** e.g. `osm:node/123`; dedupes repeat discovery runs. */
  @Column({ type: 'varchar', length: 100, default: '' })
  externalId: string;

  /** The Discover search (a `discover` activity row) that found it; null for older or manual ones. */
  @Column({ type: 'varchar', length: 36, nullable: true })
  searchId: string | null;

  @Column({ type: jsonColumnType() })
  signals: CompanySignal[];

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  profiledAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}

/**
 * found: waiting for the owner to pick it (a search turned it up, or the owner rejected its first message);
 * new: picked or added, Arjun writes to it; write_failed: the first message could not be written or sent.
 */
export type ProspectStatus =
  'found' | 'new' | 'queued' | 'contacted' | 'replied' | 'lost' | 'opted_out' | 'write_failed';

@Entity('sales_agent_prospects')
@Index(['businessId', 'status'])
// One prospect per person. Two phones with one email may stay apart: branches of a business share an address.
@Index('UQ_sales_prospects_phone', ['businessId', 'phone'], { unique: true, where: `"phone" <> ''` })
@Index('UQ_sales_prospects_email', ['businessId', 'email'], {
  unique: true,
  where: `"phone" = '' AND "email" <> ''`,
})
export class SalesProspect {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 36, nullable: true })
  companyId: string | null;

  @Column({ type: 'varchar', length: 200, default: '' })
  name: string;

  @Column({ type: 'varchar', length: 200, default: '' })
  companyName: string;

  @Column({ type: 'varchar', length: 120, default: '' })
  title: string;

  /** Digits only, with country code. */
  @Column({ type: 'varchar', length: 20, default: '' })
  phone: string;

  @Column({ type: 'varchar', length: 200, default: '' })
  email: string;

  /** Chosen when the first message is written; replies come back on the same channel. */
  @Column({ type: 'varchar', length: 20, nullable: true })
  channel: SalesChannelName | null;

  @Column({ type: 'varchar', length: 20, default: 'new' })
  status: ProspectStatus;

  @Column({ type: 'text', default: '' })
  notes: string;

  @Column({ type: 'varchar', length: 40, default: 'manual' })
  source: string;

  @Column({ type: 'int', default: 0 })
  writeAttempts: number;

  /** The CRM deal the lead autopilot opened when this prospect turned hot. */
  @Column({ type: 'varchar', length: 36, nullable: true })
  dealId: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

export type OutboxStatus = 'pending_review' | 'approved' | 'sending' | 'sent' | 'rejected' | 'cancelled' | 'failed';

@Entity('sales_agent_outbox')
@Index(['businessId', 'status'])
@Index(['prospectId'])
export class SalesOutboxItem {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 36 })
  prospectId: string;

  @Column({ type: 'varchar', length: 20 })
  channel: SalesChannelName;

  /** `sequence` = cold outreach step, `reply` = answer to the prospect. */
  @Column({ type: 'varchar', length: 20, default: 'sequence' })
  kind: 'sequence' | 'reply';

  @Column({ type: 'int', default: 1 })
  step: number;

  @Column({ type: 'varchar', length: 200, default: '' })
  subject: string;

  @Column({ type: 'text' })
  body: string;

  @Column({ type: 'varchar', length: 20 })
  status: OutboxStatus;

  @Column({ type: dateColumnType(), transformer: DateTransformer })
  sendAt: Date;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  sentAt: Date | null;

  @Column({ type: 'varchar', length: 300, default: '' })
  providerMessageId: string;

  @Column({ type: 'varchar', length: 300, default: '' })
  inReplyTo: string;

  @Column({ type: 'text', default: '' })
  error: string;

  /** `you` | `autopilot` | '' */
  @Column({ type: 'varchar', length: 20, default: '' })
  approvedBy: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

export interface ThreadEntry {
  from: 'agent' | 'prospect';
  text: string;
  at: string;
  /** Where this message went or came from: one lead's chat can hold WhatsApp and email (older entries have none). */
  channel?: SalesChannelName;
  /** Inbound WhatsApp message id / email Message-ID, so a redelivery is handled once. */
  ref?: string;
}

export type ConversationStage =
  | 'initial_outreach'
  | 'engaged'
  | 'qualifying'
  | 'presenting'
  | 'negotiating'
  | 'closing'
  | 'closed_won'
  | 'closed_lost';

@Entity('sales_agent_conversations')
@Index(['businessId', 'status'])
export class SalesConversation {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 36 })
  prospectId: string;

  @Column({ type: 'varchar', length: 20 })
  channel: SalesChannelName;

  @Column({ type: jsonColumnType() })
  thread: ThreadEntry[];

  @Column({ type: 'varchar', length: 30, default: '' })
  intent: string;

  @Column({ type: 'varchar', length: 30, default: 'initial_outreach' })
  stage: ConversationStage;

  /** open = the agent handles it, needs_human = handed back, closed = done. */
  @Column({ type: 'varchar', length: 20, default: 'open' })
  status: 'open' | 'needs_human' | 'closed';

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('sales_agent_activity')
@Index(['businessId', 'createdAt'])
export class SalesActivity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 40 })
  type: string;

  @Column({ type: jsonColumnType() })
  details: Record<string, unknown>;

  @CreateDateColumn()
  createdAt: Date;
}
