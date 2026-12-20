export type SocialPlatform = 'instagram' | 'facebook' | 'telegram' | 'youtube' | 'x' | 'linkedin';
/** unknown = publishing was cut off; a person must say whether the post is live. */
export type SocialPostStatus = 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'unknown';
export type SocialMediaType = 'IMAGE' | 'VIDEO';
export type RuleMatchType = 'contains' | 'exact' | 'regex' | 'all';
export type CommentLogStatus = 'success' | 'failed' | 'ignored' | 'moderated' | 'pending' | 'sending' | 'escalated';
export type CommentCategory = 'question' | 'compliment' | 'complaint' | 'spam' | 'abusive' | 'lead' | 'other';

export interface AgentSettings {
  commentAgent?: boolean;
  replyMode?: 'auto' | 'approval';
  knowledgeBase?: string;
  leadReply?: string;
  leadDm?: string;
  hideSpam?: boolean;
  dmAgent?: boolean;
  iceBreakers?: string[];
  leadsSheetId?: string;
}

export interface SocialDmThread {
  id: string;
  accountId: string;
  threadId: string;
  mode: 'bot' | 'human' | 'stopped';
  reason: string | null;
  leadName: string | null;
  leadPhone: string | null;
  requirement: string | null;
  updatedAt: string;
}
export type RuleAppliesTo = 'comments' | 'dms' | 'both';

export interface SocialAccount {
  id: string;
  businessId: string;
  platform: SocialPlatform;
  accountName: string;
  accountId: string;
  pageId: string | null;
  webhookVerifyToken: string | null;
  /** Absent on servers older than this field. */
  aiAutoReply?: boolean;
  /** Test mode: automated replies, DMs and scheduled posts are logged, not sent. */
  dryRun?: boolean;
  /** Nothing is sent or published on this account. */
  paused?: boolean;
  /** Instagram/Facebook posts wait for a person to approve them. */
  requireApproval?: boolean;
  dailyReplyCap?: number;
  dailyDmCap?: number;
  status: 'connected' | 'disconnected';
  tokenExpiresAt: string | null;
  metadata: string;
  createdAt: string;
  updatedAt: string;
}

/** Instagram analytics (GET /social-automation/analytics/:accountId). null = Meta has no data (not zero). */
export type InsightMetrics = Record<string, number | null>;

export interface InstagramAnalytics {
  account: { id: string; accountName: string };
  days: { date: string; followersCount: number | null; mediaCount: number | null; metrics: InsightMetrics }[];
  posts: {
    mediaId: string;
    productType: 'FEED' | 'REELS' | 'STORY';
    mediaType: string | null;
    caption: string | null;
    permalink: string | null;
    postedAt: string;
    metrics: InsightMetrics;
    engagementRate: number | null;
    insightsError: string | null;
    fetchedAt: string | null;
  }[];
}

export type ContentLanguage = 'gu' | 'gu-latn' | 'hi' | 'en';
export type ContentProductType = 'FEED' | 'REELS' | 'STORY';

export interface ContentProfile {
  businessInfo?: string;
  goals?: string;
  audience?: string;
  brandVoice?: string;
  language?: ContentLanguage;
  /** One per line: "YYYY-MM-DD Name". */
  festivals?: string;
  brandColor?: string;
  competitors?: string[];
}

export interface CompetitorRow {
  username: string;
  name?: string | null;
  followers?: number | null;
  posts?: number | null;
  avgLikes?: number | null;
  avgComments?: number | null;
  engagementRate?: number | null;
  postsPerWeek?: number | null;
  error: string | null;
}

export interface HashtagUsage {
  limit: number;
  used: number;
  hashtags: { hashtag: string; firstSearchedAt: string; freesAt: string }[];
}

export interface HashtagResult {
  hashtag: string;
  avgLikes: number | null;
  avgComments: number | null;
  related: { tag: string; posts: number }[];
  posts: { likes: number | null; comments: number | null; caption?: string; mediaType?: string; permalink?: string }[];
}

/** One public post of an Instagram Business/Creator account, from Meta's Business Discovery API. */
export interface InstagramFoundPost {
  id: string;
  caption: string | null;
  mediaType: string | null;
  mediaProductType: string | null;
  mediaUrl: string | null;
  permalink: string | null;
  timestamp: string | null;
  likeCount: number | null;
  commentsCount: number | null;
  children: { id: string; mediaType: string | null; mediaUrl: string | null }[];
}

export interface InstagramFoundAccount {
  username: string;
  name: string | null;
  biography: string | null;
  website: string | null;
  profilePictureUrl: string | null;
  followersCount: number | null;
  followsCount: number | null;
  mediaCount: number | null;
  posts: InstagramFoundPost[];
  /** False when the chosen maximum was reached before the last post. */
  complete: boolean;
}

export interface TrendIdea {
  topic: string;
  format: string;
  idea: string;
  why: string;
}

export interface ContentPlanItem {
  date: string;
  time: string;
  productType: ContentProductType;
  topic: string;
  idea: string;
  festival: string | null;
}

export interface ContentPlan {
  month: string;
  items: ContentPlanItem[];
  festivals: { date: string; name: string }[];
  createdAt: string | null;
}

export interface CaptionPack {
  caption: string;
  cta: string;
  hashtags: string[];
  full: string;
  altText: string | null;
  reelScript: {
    hook: string;
    scenes: { seconds: string; shot: string; onScreenText: string; voiceover: string }[];
    cta: string;
  } | null;
  notes: string[];
}

export interface SocialReportSettings {
  enabled?: boolean;
  language?: 'gu' | 'en';
  emails?: string[];
  telegramChatId?: string;
}

export interface SocialReportSummary {
  id: string;
  period: 'week' | 'month';
  start: string;
  end: string;
  language: string;
  /** ai = AI wrote it and every number passed the check; template = built without AI. */
  narrativeSource: 'ai' | 'template';
  sentTo: string | null;
  sendError: string | null;
  createdAt: string;
}

export interface SocialPost {
  id: string;
  businessId: string;
  accountId: string | null;
  platform: SocialPlatform;
  caption: string;
  mediaUrl: string;
  mediaType: SocialMediaType;
  status: SocialPostStatus;
  scheduledAt: string | null;
  publishedAt: string | null;
  remotePostId: string | null;
  permalink: string | null;
  error: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  /** Instagram: story or feed (post / reel). */
  placement?: 'feed' | 'story';
  altText?: string | null;
  approval?: SocialApproval;
  /** Why it needs a person, or the change asked for. */
  approvalNote?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
}

export type SocialApproval = 'not_needed' | 'pending' | 'approved' | 'rejected';

export interface SocialCommentRule {
  id: string;
  businessId: string;
  name: string;
  platform: 'all' | SocialPlatform;
  postId: string | null;
  matchType: RuleMatchType;
  keywords: string;
  replyTemplates: string;
  autoLike: boolean;
  autoDm: boolean;
  autoDmTemplate: string | null;
  useAi: boolean;
  aiPrompt: string | null;
  delaySeconds: number;
  enabled: boolean;
  /** Absent on servers older than this field: treat as comments. */
  appliesTo?: RuleAppliesTo;
  triggerCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SocialCommentLog {
  id: string;
  businessId: string;
  platform: SocialPlatform;
  postId: string;
  commentId: string;
  fromUserId: string | null;
  fromUserName: string | null;
  commentText: string;
  liked: boolean;
  replied: boolean;
  replyText: string | null;
  ruleId: string | null;
  status: CommentLogStatus;
  error: string | null;
  createdAt: string;
  accountId?: string | null;
  category?: CommentCategory | null;
}

export interface SocialOverview {
  totalAccounts: number;
  connectedAccounts: number;
  totalPosts: number;
  publishedPosts: number;
  scheduledPosts: number;
  failedPosts: number;
  totalCommentsLogged: number;
  autoLikesGiven: number;
  autoRepliesSent: number;
  totalRules: number;
  activeRules: number;
  recentLogs: SocialCommentLog[];
  /** DM / Messenger volume, last 30 days. Absent on servers older than this field. */
  messages?: Record<SocialPlatform, { received: number; sent: number; customers: number }>;
  /** Absent on servers older than this field. */
  webhook?: {
    secretConfigured: boolean;
    /** reason: 'signature' (App secret mismatch) or 'no-secret' (META_APP_SECRET unset). */
    lastRejected: { at: string; reason: 'signature' | 'no-secret' } | null;
    /** Meta's last accepted webhook since the server started (in memory). */
    lastDelivery?: { at: string; object: string; comments: number; messages: number } | null;
    /** A comment or DM for an Instagram/Page ID that no connected account matches. */
    lastUnmatched?: { at: string; platform: SocialPlatform; accountId: string } | null;
    serverStartedAt?: string;
  };
}

export interface SimulateCommentResult {
  matched: boolean;
  message?: string;
  ruleName?: string;
  ruleId?: string;
  matchType?: string;
  willAutoLike?: boolean;
  willAutoDm?: boolean;
  dmText?: string | null;
  generatedReply?: string;
  delaySeconds?: number;
}

export interface SocialAccountInput {
  platform: SocialPlatform;
  accountName?: string;
  /** Not needed for Telegram: the server reads the bot id from the token. */
  accountId?: string;
  /** Write-only: the API never returns it. Leave empty on update to keep the stored token. */
  accessToken?: string;
  pageId?: string;
  webhookVerifyToken?: string;
  aiAutoReply?: boolean;
  dryRun?: boolean;
  paused?: boolean;
  requireApproval?: boolean;
  dailyReplyCap?: number;
  dailyDmCap?: number;
  /** X only: the other three keys of the app (the access token goes in accessToken). */
  apiKey?: string;
  apiSecret?: string;
  accessTokenSecret?: string;
  /** YouTube only: the connected google_youtube integration. */
  integrationId?: string;
}

export interface SocialPostInput {
  platform: SocialPlatform;
  caption: string;
  /** Not used for X posts (text only). */
  mediaUrl?: string;
  mediaType?: SocialMediaType;
  scheduledAt?: string | null;
  publishNow?: boolean;
  accountId?: string;
  placement?: 'feed' | 'story';
  altText?: string;
}

export interface SocialRuleInput {
  name: string;
  platform: 'all' | SocialPlatform;
  appliesTo?: RuleAppliesTo;
  postId?: string;
  matchType: RuleMatchType;
  keywords: string[];
  replyTemplates: string[];
  autoLike: boolean;
  autoDm: boolean;
  autoDmTemplate?: string;
  useAi: boolean;
  aiPrompt?: string;
  delaySeconds: number;
  enabled: boolean;
}

/** One Instagram DM / Facebook Messenger conversation in the Chats inbox. */
export interface SocialThread {
  accountId: string;
  accountName: string;
  threadId: string;
  customerName: string | null;
  lastText: string;
  lastDirection: 'in' | 'out';
  lastAt: string;
}

export interface SocialMessage {
  id: string;
  accountId: string;
  platform: SocialPlatform;
  threadId: string;
  customerName: string | null;
  direction: 'in' | 'out';
  text: string | null;
  mediaUrl: string | null;
  createdAt: string;
}
