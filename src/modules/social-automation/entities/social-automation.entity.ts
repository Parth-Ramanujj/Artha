import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { dateColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';
import { secretTransformer } from './secret.transformer';

export type SocialPlatform = 'instagram' | 'facebook' | 'telegram' | 'youtube' | 'x' | 'linkedin';
/** 'unknown': the platform never answered, so it may be live. A person checks before it can go out again. */
export type SocialPostStatus = 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'unknown';
export type SocialMediaType = 'IMAGE' | 'VIDEO';
/** not_needed: publishes as scheduled. pending: waits for a person. approved / rejected: a person decided. */
export type SocialApproval = 'not_needed' | 'pending' | 'approved' | 'rejected';
export type RuleMatchType = 'contains' | 'exact' | 'regex' | 'all';
/** pending: a drafted reply waits for a person. escalated: a person must answer (no reply drafted). */
export type CommentLogStatus = 'success' | 'failed' | 'ignored' | 'moderated' | 'pending' | 'sending' | 'escalated';
export type RuleAppliesTo = 'comments' | 'dms' | 'both';

/** Connected Instagram / Facebook Page Account */
@Entity('social_accounts')
@Index(['businessId'])
@Index(['accountId'])
export class SocialAccount {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 20 })
  platform: SocialPlatform;

  @Column({ type: 'varchar', length: 150 })
  accountName: string;

  /** Instagram Business Account ID or Facebook Page ID */
  @Column({ type: 'varchar', length: 100 })
  accountId: string;

  /** Long-lived Page Access Token. Never returned by the API (select: false). */
  @Column({ type: 'text', select: false, transformer: secretTransformer })
  accessToken: string;

  /** Associated Facebook Page ID (required for Instagram Graph API) */
  @Column({ type: 'varchar', length: 100, nullable: true })
  pageId: string | null;

  /** Custom webhook verification token configured in Meta developer portal */
  @Column({ type: 'varchar', length: 150, nullable: true })
  webhookVerifyToken: string | null;

  /** The business's AI chatbot answers DMs on this account that no rule answered. */
  @Column({ type: 'boolean', default: false })
  aiAutoReply: boolean;

  /** Test mode: automated replies, DMs and scheduled posts are logged, not sent. New Meta accounts start here. */
  @Column({ type: 'boolean', default: false })
  dryRun: boolean;

  /** Kill switch for this account: nothing is sent or published, reads continue. */
  @Column({ type: 'boolean', default: false })
  paused: boolean;

  /** Most automated comment replies (incl. private replies) per day. */
  @Column({ type: 'integer', default: 200 })
  dailyReplyCap: number;

  /** Most automated DMs per day. */
  @Column({ type: 'integer', default: 200 })
  dailyDmCap: number;

  /** JSON ReportSettings: weekly/monthly report on or off, language, email and Telegram recipients. */
  @Column({ type: 'text', default: '{}' })
  reportSettings: string;

  /** JSON ContentProfile: business info, goals, audience, brand voice, language, own festival dates, brand colour. */
  @Column({ type: 'text', default: '{}' })
  contentProfile: string;

  /** Every Instagram/Facebook post of this account waits for a person to approve it before it publishes. */
  @Column({ type: 'boolean', default: true })
  requireApproval: boolean;

  /** JSON AgentSettings: comment agent on/off, reply mode, knowledge base, lead replies, hide spam. */
  @Column({ type: 'text', default: '{}' })
  agentSettings: string;

  @Column({ type: 'varchar', length: 20, default: 'connected' })
  status: 'connected' | 'disconnected';

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  tokenExpiresAt: Date | null;

  /** Extra profile metadata, e.g. profile picture, follower count */
  @Column({ type: 'text', default: '{}' })
  metadata: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

/** Automated / Scheduled Social Post */
@Entity('social_posts')
@Index(['businessId'])
@Index(['status', 'scheduledAt'])
export class SocialPost {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 36, nullable: true })
  accountId: string | null;

  @Column({ type: 'varchar', length: 20, default: 'instagram' })
  platform: SocialPlatform;

  @Column({ type: 'text' })
  caption: string;

  /** Publicly accessible URL for image or video */
  @Column({ type: 'text' })
  mediaUrl: string;

  @Column({ type: 'varchar', length: 20, default: 'IMAGE' })
  mediaType: SocialMediaType;

  @Column({ type: 'varchar', length: 20, default: 'draft' })
  status: SocialPostStatus;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  scheduledAt: Date | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  publishedAt: Date | null;

  /** ID returned by Meta after successful publication */
  @Column({ type: 'varchar', length: 100, nullable: true })
  remotePostId: string | null;

  /** Public URL to the post on Instagram or Facebook */
  @Column({ type: 'text', nullable: true })
  permalink: string | null;

  @Column({ type: 'text', nullable: true })
  error: string | null;

  /** Instagram's id for the prepared media, saved before publishing so a crash can be checked afterwards. */
  @Column({ type: 'varchar', length: 100, nullable: true })
  containerId: string | null;

  /** Times the scheduler tried again after a refusal that will pass (rate limit, video still processing). */
  @Column({ type: 'integer', default: 0 })
  attempts: number;

  /** YouTube upload options as JSON (tags, privacy, playlist, thumbnail, series part). */
  @Column({ type: 'text', nullable: true })
  options: string | null;

  /** Instagram: 'story' publishes as a story (no caption), 'feed' as a post or reel. */
  @Column({ type: 'varchar', length: 10, default: 'feed' })
  placement: 'feed' | 'story';

  /** Instagram image alt text for blind users (feed images only). */
  @Column({ type: 'text', nullable: true })
  altText: string | null;

  @Column({ type: 'varchar', length: 20, default: 'not_needed' })
  approval: SocialApproval;

  /** Why it needs a person (e.g. "mentions a price or offer"), or the change asked for when rejected. */
  @Column({ type: 'text', nullable: true })
  approvalNote: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  approvedBy: string | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  approvedAt: Date | null;

  /** sha256 of the one client approval link token; the token itself is never stored. */
  @Column({ type: 'varchar', length: 64, nullable: true, select: false })
  approvalTokenHash: string | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  approvalTokenExpiresAt: Date | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  createdBy: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

/** Rules for automatically replying to and liking comments */
@Entity('social_comment_rules')
@Index(['businessId'])
export class SocialCommentRule {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ type: 'varchar', length: 20, default: 'all' })
  platform: 'all' | SocialPlatform;

  /** Specific post ID to target, or null for all posts */
  @Column({ type: 'varchar', length: 100, nullable: true })
  postId: string | null;

  @Column({ type: 'varchar', length: 20, default: 'contains' })
  matchType: RuleMatchType;

  /** JSON array of keywords, e.g. ["price", "cost", "dm", "link"] */
  @Column({ type: 'text', default: '[]' })
  keywords: string;

  /** JSON array of reply variations to rotate randomly and avoid spam detection */
  @Column({ type: 'text', default: '[]' })
  replyTemplates: string;

  /** Whether to automatically hit like on matching comments */
  @Column({ type: 'boolean', default: true })
  autoLike: boolean;

  /** Whether to also send an automated private direct message (DM) */
  @Column({ type: 'boolean', default: false })
  autoDm: boolean;

  @Column({ type: 'text', nullable: true })
  autoDmTemplate: string | null;

  /** Whether to use AI (OpenAI / Gemini) to craft dynamic, human-like replies */
  @Column({ type: 'boolean', default: false })
  useAi: boolean;

  /** Custom AI prompt or persona instructions for comment replies */
  @Column({ type: 'text', nullable: true })
  aiPrompt: string | null;

  /** Delay in seconds before replying (anti-spam measure, recommended: 2-5s) */
  @Column({ type: 'integer', default: 3 })
  delaySeconds: number;

  @Column({ type: 'boolean', default: true })
  enabled: boolean;

  /** What the rule answers: post comments, Instagram/Facebook DMs, or both. */
  @Column({ type: 'varchar', length: 20, default: 'comments' })
  appliesTo: RuleAppliesTo;

  @Column({ type: 'integer', default: 0 })
  triggerCount: number;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

/** Activity logs of processed comments, auto-likes and auto-replies */
@Entity('social_comment_logs')
@Index(['businessId', 'createdAt'])
@Index(['businessId', 'commentId'], { unique: true })
export class SocialCommentLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 20 })
  platform: SocialPlatform;

  @Column({ type: 'varchar', length: 100 })
  postId: string;

  @Column({ type: 'varchar', length: 100 })
  commentId: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  fromUserId: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  fromUserName: string | null;

  @Column({ type: 'text' })
  commentText: string;

  @Column({ type: 'boolean', default: false })
  liked: boolean;

  @Column({ type: 'boolean', default: false })
  replied: boolean;

  @Column({ type: 'text', nullable: true })
  replyText: string | null;

  @Column({ type: 'varchar', length: 36, nullable: true })
  ruleId: string | null;

  @Column({ type: 'varchar', length: 20, default: 'success' })
  status: CommentLogStatus;

  /** SocialAccount.id the comment came to (comment agent; older rows have none). */
  @Column({ type: 'varchar', length: 36, nullable: true })
  accountId: string | null;

  /** Comment agent: question, compliment, complaint, spam, abusive, lead or other. */
  @Column({ type: 'varchar', length: 20, nullable: true })
  category: string | null;

  @Column({ type: 'text', nullable: true })
  error: string | null;

  @CreateDateColumn()
  createdAt: Date;
}

/** A comment or DM a platform delivered, kept until it is handled. */
@Entity('social_events')
export class SocialEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 10 })
  kind: 'comment' | 'message';

  @Column({ type: 'text' })
  payload: string;

  @Column({ type: 'integer', default: 0 })
  attempts: number;

  @Index()
  @Column({ type: dateColumnType(), transformer: DateTransformer })
  nextTryAt: Date;

  @CreateDateColumn()
  createdAt: Date;
}

/** One Instagram DM or Facebook Messenger message, in or out. A thread is (accountId, threadId). */
@Entity('social_messages')
@Index(['businessId', 'platform', 'createdAt'])
@Index(['accountId', 'threadId'])
export class SocialMessage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  /** SocialAccount.id the conversation belongs to. */
  @Column({ type: 'varchar', length: 36 })
  accountId: string;

  @Column({ type: 'varchar', length: 20 })
  platform: SocialPlatform;

  /** The customer's Instagram-scoped or Page-scoped user ID. */
  @Column({ type: 'varchar', length: 100 })
  threadId: string;

  @Column({ type: 'varchar', length: 150, nullable: true })
  customerName: string | null;

  @Column({ type: 'varchar', length: 10 })
  direction: 'in' | 'out';

  @Column({ type: 'text', nullable: true })
  text: string | null;

  @Column({ type: 'text', nullable: true })
  mediaUrl: string | null;

  /** Meta's message id (mid); unique, so a webhook retry or the echo of our own send is stored once. */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 200, nullable: true })
  remoteMessageId: string | null;

  @CreateDateColumn()
  createdAt: Date;
}

/** One row per account per day: follower count for growth charts plus that day's account insights. */
@Entity('social_account_stats')
@Index(['accountId', 'date'], { unique: true })
export class SocialAccountStat {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  /** SocialAccount.id */
  @Column({ type: 'varchar', length: 36 })
  accountId: string;

  /** YYYY-MM-DD (UTC) the numbers belong to. */
  @Column({ type: 'varchar', length: 10 })
  date: string;

  @Column({ type: 'integer', nullable: true })
  followersCount: number | null;

  @Column({ type: 'integer', nullable: true })
  mediaCount: number | null;

  /** JSON {metric: number|null} of the day's account insights; null = Meta returned no data (not zero). */
  @Column({ type: 'text', default: '{}' })
  metrics: string;

  @CreateDateColumn()
  createdAt: Date;
}

/** Latest insights of one Instagram post, reel or story. Carousel children have none (Meta's rule). */
@Entity('social_media_insights')
@Index(['accountId', 'postedAt'])
export class SocialMediaInsight {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  /** SocialAccount.id */
  @Column({ type: 'varchar', length: 36 })
  accountId: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 100 })
  mediaId: string;

  /** FEED, REELS or STORY: decides which metrics Meta supports. */
  @Column({ type: 'varchar', length: 20 })
  productType: string;

  /** IMAGE, VIDEO or CAROUSEL_ALBUM */
  @Column({ type: 'varchar', length: 30, nullable: true })
  mediaType: string | null;

  @Column({ type: 'text', nullable: true })
  caption: string | null;

  @Column({ type: 'text', nullable: true })
  permalink: string | null;

  @Column({ type: dateColumnType(), transformer: DateTransformer })
  postedAt: Date;

  /** JSON {metric: number|null}; null = Meta has no data yet (not zero). */
  @Column({ type: 'text', default: '{}' })
  metrics: string;

  /** Why insights are missing, e.g. a story with fewer than 5 viewers. */
  @Column({ type: 'text', nullable: true })
  insightsError: string | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  fetchedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

/** One weekly or monthly Instagram report: its numbers, the summary text and the HTML that was sent. */
@Entity('social_reports')
@Index(['accountId', 'period', 'start'], { unique: true })
export class SocialReport {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  /** SocialAccount.id */
  @Column({ type: 'varchar', length: 36 })
  accountId: string;

  @Column({ type: 'varchar', length: 10 })
  period: 'week' | 'month';

  /** YYYY-MM-DD, first and last day covered (business time zone). */
  @Column({ type: 'varchar', length: 10 })
  start: string;

  @Column({ type: 'varchar', length: 10 })
  end: string;

  @Column({ type: 'varchar', length: 5 })
  language: string;

  /** JSON ReportData: every number the summary may use. */
  @Column({ type: 'text' })
  data: string;

  @Column({ type: 'text' })
  narrative: string;

  /** ai = written by the AI and passed the number check; template = built without AI. */
  @Column({ type: 'varchar', length: 10 })
  narrativeSource: 'ai' | 'template';

  @Column({ type: 'text' })
  html: string;

  /** Where it was sent, e.g. "email:a@b.com, telegram:123". */
  @Column({ type: 'text', nullable: true })
  sentTo: string | null;

  @Column({ type: 'text', nullable: true })
  sendError: string | null;

  @CreateDateColumn()
  createdAt: Date;
}

/** A month's content calendar for one account: the planned posts, reels and stories. */
@Entity('social_content_plans')
@Index(['accountId', 'month'], { unique: true })
export class SocialContentPlan {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  /** SocialAccount.id */
  @Column({ type: 'varchar', length: 36 })
  accountId: string;

  /** YYYY-MM */
  @Column({ type: 'varchar', length: 7 })
  month: string;

  /** JSON PlanItem[] */
  @Column({ type: 'text' })
  items: string;

  @CreateDateColumn()
  createdAt: Date;
}

/**
 * DM agent state of one customer chat: who answers it (bot, a person, or nobody after "stop") and the lead
 * details collected so far.
 */
@Entity('social_dm_threads')
@Index(['accountId', 'threadId'], { unique: true })
@Index(['businessId', 'mode'])
export class SocialDmThread {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  /** SocialAccount.id */
  @Column({ type: 'varchar', length: 36 })
  accountId: string;

  @Column({ type: 'varchar', length: 100 })
  threadId: string;

  /** bot: the agent answers. human: handed to a person. stopped: the customer opted out of automated messages. */
  @Column({ type: 'varchar', length: 10, default: 'bot' })
  mode: 'bot' | 'human' | 'stopped';

  /** Why it left the bot, e.g. "asked for a person", "complaint", "not in the knowledge base". */
  @Column({ type: 'varchar', length: 200, nullable: true })
  reason: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  leadName: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  leadPhone: string | null;

  @Column({ type: 'text', nullable: true })
  requirement: string | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  hotAlertedAt: Date | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  sheetSavedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

/**
 * Hashtags an Instagram account looked up through the Hashtag Search API. Meta allows 30 different
 * hashtags per account in a rolling 7 days; a repeat inside that time is free and does not restart it.
 */
@Entity('social_hashtag_searches')
@Index(['accountId', 'hashtag'], { unique: true })
export class SocialHashtagSearch {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  /** SocialAccount.id */
  @Column({ type: 'varchar', length: 36 })
  accountId: string;

  @Column({ type: 'varchar', length: 100 })
  hashtag: string;

  @Column({ type: 'varchar', length: 50, nullable: true })
  hashtagId: string | null;

  /** Start of this hashtag's 7-day slot. */
  @Column({ type: dateColumnType(), transformer: DateTransformer })
  firstSearchedAt: Date;

  @Column({ type: dateColumnType(), transformer: DateTransformer })
  lastSearchedAt: Date;

  /** Last result (top posts and related hashtags), JSON. */
  @Column({ type: 'text', default: '{}' })
  result: string;
}
