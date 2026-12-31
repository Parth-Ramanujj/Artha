// API Service Layer for Artha Dashboard
// Centralized API client with TypeScript types

import { warnIfInsecureHttpUrl } from '../utils/urlSecurity';
import type { Caps, WorkforceCatalog } from '../components/ai-workforce/agents';
import type { BulkReplaceResult, SplitJob, YoutubeQuota, YoutubeSettings, YoutubeStats } from '../types/youtubeStudio';
import type {
  PublishedStudioMessage,
  StudioCapabilities,
  StudioContent,
  NewMetaTemplate,
  StudioKind,
  StudioMessage,
  StudioProduct,
  StudioTemplate,
  StudioTestResult,
  TemplateAdvice,
  TemplateAutoTest,
  ValidationResult,
} from '../types/messageStudio';
import type {
  FlowCategory,
  FormDefinition,
  PublishResult,
  WhatsAppForm,
  WhatsAppFormSubmission,
} from '../types/whatsappForm';
import type {
  DiscoverInput,
  DiscoverJob,
  Region,
  SalesSearch,
  NewProspect,
  WebHit,
  WebPlatform,
  SalesActivity,
  SalesAgentConfig,
  SalesChannelName,
  SalesCompany,
  SalesConversation,
  SalesTemplateOption,
  SalesOutboxItem,
  SalesOverview,
  SalesPage,
  SalesProspect,
} from '../types/salesAgent';
import type { MapResult, PageOptions, PageRow, ScrapedPage, ScrapeJob } from '../types/scraping';
import type { Profile } from '../types/profile';
import type { InstagramKind, InstagramResult } from '../types/instagram';
import type { TelegramResult } from '../types/telegram';
import type { FacebookKind, FacebookResult, ThreadsAccount, ThreadsKind, ThreadsResult } from '../types/meta';
import type {
  PlatformReadiness,
  SaveChannel,
  SavePlatform,
  SaveSellerDocument,
  SaveSellerProfile,
  SellerChannel,
  SellerDocument,
  SellerDocumentList,
  SellerPlatform,
  SellerProfile,
} from '../types/sellerHub';
import type { XAccount, XKind, XResult } from '../types/x';
import type { YoutubeAccount, YoutubeKind, YoutubeResult } from '../types/youtube';
import type { GbpConfig, GbpLocation, GbpOverview, GbpReview, GbpSyncSummary } from '../types/googleBusiness';
import type {
  AdCampaignList,
  AdDateRange,
  AdInCampaign,
  AdLocation,
  CreateAdCampaignInput,
  MetaAdsAccount,
  MetaAdsPage,
} from '../types/metaAds';
import type {
  SimulateCommentResult,
  SocialAccount,
  SocialAccountInput,
  InstagramAnalytics,
  SocialReportSettings,
  ContentProfile,
  AgentSettings,
  SocialDmThread,
  CompetitorRow,
  HashtagResult,
  InstagramFoundAccount,
  HashtagUsage,
  TrendIdea,
  ContentPlan,
  CaptionPack,
  ContentLanguage,
  ContentProductType,
  SocialReportSummary,
  SocialCommentLog,
  SocialCommentRule,
  SocialMessage,
  SocialOverview,
  SocialPlatform,
  SocialPost,
  SocialPostInput,
  SocialRuleInput,
  SocialThread,
} from '../types/socialAutomation';
import type {
  LibraryAutomation,
  LibraryAutomationInput,
  LibraryItem,
  LibraryItemInput,
  LibraryOverview,
  LibraryRun,
  LibraryTarget,
} from '../types/library';
import type {
  ComplianceReport,
  GreetingLogEntry,
  GrowthLink,
  GrowthLinkInput,
  GrowthSettings,
  GrowthSettingsInput,
  SummaryPreview,
} from '../types/growth';

// Resolve the API base URL. By default this is the same-origin relative path '/api',
// correct when the dashboard and API are served from the same origin (the default
// single-container setup). For a split-origin deployment (dashboard hosted separately
// from the API), set VITE_API_URL at build time to the API ORIGIN — e.g.
// `VITE_API_URL=https://gateway.example.com` — and the '/api' prefix is appended here.
// Previously VITE_API_URL was documented but never read, so the dashboard always called
// same-origin '/api' and a split deployment failed with "Invalid API Key" (#91).
// Exported so direct fetches (e.g. auth/validate in Login.tsx / App.tsx) honor VITE_API_URL
// too — otherwise split-origin deployments break. Empty VITE_API_URL → '/api'.
const API_ORIGIN = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');
export const API_BASE_URL = `${API_ORIGIN}/api`;
// Warn (not refuse — would break dev + TLS-terminating-proxy) when the API origin is an
// insecure http:// URL pointing at a non-localhost host (API keys sent in cleartext).
if (API_ORIGIN) warnIfInsecureHttpUrl(API_ORIGIN, 'VITE_API_URL');

// =============================================================================
// Types
// =============================================================================

export interface Session {
  id: string;
  name: string;
  status:
    | 'created'
    | 'initializing'
    | 'authenticating'
    | 'qr_ready'
    | 'ready'
    | 'disconnected'
    | 'action_required'
    | 'failed';
  /**
   * Whether the gateway holds a live engine for this session right now. The precondition the
   * lifecycle routes enforce, and not derivable from `status`: `disconnected` covers both a session
   * mid automatic-reconnect (engine present, start 400s) and one stopped through stop() (no engine).
   * Optional only because a dashboard can be served by a gateway that predates the field.
   */
  engineLoaded?: boolean;
  engineType?: 'whatsapp-web.js' | 'baileys' | 'cloud-api' | null;
  phone?: string | null;
  pushName?: string | null;
  lastActive?: string | null;
  createdAt: string;
  updatedAt: string;
  /** Human-readable reason carried while the status is 'failed' (terminal failure) or
   * 'action_required' (operator must intervene, e.g. acknowledge an onboarding modal). */
  lastError?: string | null;
}

export interface SessionStats {
  total: number;
  active: number;
  ready: number;
  disconnected: number;
  byStatus: Record<string, number>;
  memoryUsage: { heapUsed: number; heapTotal: number; rss: number };
}

export type WebhookFilterOperator = 'is' | 'isNot' | 'contains' | 'equals';

export interface WebhookFilterCondition {
  field: string;
  operator: WebhookFilterOperator;
  value: string | string[] | boolean;
  caseSensitive?: boolean;
}

export interface WebhookFilters {
  conditions: WebhookFilterCondition[];
}

export interface Webhook {
  id: string;
  sessionId: string;
  url: string;
  events: string[];
  filters?: WebhookFilters | null;
  active: boolean;
  secret?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MessageTemplate {
  id: string;
  sessionId: string;
  name: string;
  body: string;
  header?: string | null;
  footer?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TemplatePayload {
  name: string;
  body: string;
  header?: string | null;
  footer?: string | null;
}

export interface ApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  role: 'admin' | 'operator' | 'viewer';
  allowedIps?: string[];
  allowedSessions?: string[];
  businessId?: string | null;
  allowedFeatures?: string[] | null;
  isActive: boolean;
  expiresAt?: string;
  lastUsedAt?: string;
  usageCount: number;
  createdAt: string;
  apiKey?: string; // Only returned on creation
}

export interface AllCredentialsExport {
  exportedAt: string;
  version: string;
  summary: {
    totalSessions: number;
    totalIntegrations: number;
    totalSocialAccounts: number;
    totalSystemApiKeys: number;
    hasCloudApi: boolean;
    hasTwilio: boolean;
    hasElevenLabs: boolean;
    hasSarvam: boolean;
    hasDeepgram: boolean;
    hasLlm: boolean;
    activeAiProviders: string[];
  };
  whatsapp: {
    cloudApi: {
      isConfigured: boolean;
      accessToken: string | null;
      phoneNumberId: string | null;
      wabaId: string | null;
      verifyToken: string | null;
      appSecret: string | null;
      appId: string | null;
      graphVersion: string;
    };
    sessions: Array<{
      id: string;
      name: string;
      phone: string | null;
      pushName: string | null;
      engineType: string | null;
      status: string;
      businessId: string | null;
      proxyUrl: string | null;
      proxyType: string | null;
      connectedAt: string | null;
      cloudApiConfig?: {
        accessToken?: string;
        phoneNumberId?: string;
        wabaId?: string;
        verifyToken?: string;
      } | null;
      config: Record<string, unknown>;
    }>;
  };
  aiAndCalling: {
    telephonyPublicUrl: string | null;
    twilio: {
      isConfigured: boolean;
      accountSid: string | null;
      authToken: string | null;
      phoneNumber: string | null;
      source: 'database' | 'environment' | 'none';
    };
    elevenLabs: {
      isConfigured: boolean;
      apiKey: string | null;
      voiceId: string | null;
      model: string | null;
      outputFormat: string | null;
      source: 'database' | 'environment' | 'none';
    };
    sarvam: {
      isConfigured: boolean;
      apiKey: string | null;
      defaultGujaratiVoice: string;
      defaultHindiVoice: string;
      source: 'database' | 'environment' | 'none';
    };
    deepgram: {
      isConfigured: boolean;
      apiKey: string | null;
      source: 'database' | 'environment' | 'none';
    };
    chariot?: {
      isConfigured: boolean;
      apiKey: string | null;
      voiceId: string | null;
      source: 'database' | 'environment' | 'none';
    };
    llm: {
      isConfigured: boolean;
      provider: string;
      customApiKey: string | null;
      customBaseUrl: string | null;
      customModel: string | null;
      groqModel: string;
      primaryGroqKey: string | null;
      groqKeyPool: string[];
      geminiApiKey: string | null;
      openRouterApiKey: string | null;
      openAiApiKey: string | null;
      source: 'database' | 'environment' | 'none';
    };
  };
  integrations: Array<{
    id: string;
    businessId: string;
    type: string;
    name: string;
    status: string;
    enabled: boolean;
    config: Record<string, unknown> | null;
    metadata: Record<string, unknown> | null;
    lastError: string | null;
    createdAt: string;
  }>;
  socialAccounts: Array<{
    id: string;
    businessId: string;
    platform: string;
    accountName: string;
    accountId: string;
    accessToken: string;
    xCredentials?: {
      apiKey: string;
      apiSecret: string;
      accessToken: string;
      accessTokenSecret: string;
    } | null;
    pageId: string | null;
    webhookVerifyToken: string | null;
    status: string;
    createdAt: string;
  }>;
  systemApiKeys: {
    keys: Array<{
      id: string;
      name: string;
      keyPrefix: string;
      role: string;
      allowedIps: string[] | null;
      allowedSessions: string[] | null;
      businessId: string | null;
      allowedFeatures: string[] | null;
      isActive: boolean;
      expiresAt: string | null;
      lastUsedAt: string | null;
      usageCount: number;
      createdAt: string;
    }>;
  };
  platformSecrets: {
    razorpay: {
      keyId: string | null;
      keySecret: string | null;
      isConfigured: boolean;
    };
    storageS3: {
      accessKeyId: string | null;
      secretAccessKey: string | null;
      bucket: string | null;
      region: string | null;
      endpoint: string | null;
      isConfigured: boolean;
    };
    metricsToken: string | null;
    metaAppSecret: string | null;
    encryptionConfigured: boolean;
    jwtSecretConfigured: boolean;
  };
}

export interface AuditLog {
  id: string;
  action: string;
  severity: 'info' | 'warn' | 'error';
  apiKeyId?: string;
  apiKeyName?: string;
  sessionId?: string;
  sessionName?: string;
  ipAddress?: string;
  method?: string;
  path?: string;
  statusCode?: number;
  errorMessage?: string;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}

export interface MessageResponse {
  messageId: string;
  timestamp: number;
  /** send-file only: the type it went as. */
  sentAs?: 'image' | 'video' | 'audio' | 'document';
  /** send-file only: a big video was made smaller to fit Meta's 16 MB. */
  shrunk?: boolean;
}

// Mirrors the backend engine ChatKind (dashboard cannot import wa-id.ts).
export type ChatKind = 'individual' | 'group' | 'channel' | 'status' | 'broadcast' | 'unknown';

// Chat summary returned by GET /sessions/:id/chats (mirrors the backend ChatSummary).
export interface Chat {
  id: string;
  name: string;
  isGroup: boolean;
  kind: ChatKind;
  unreadCount: number;
  timestamp: number;
  lastMessage?: string;
}

// Engine-neutral message types (mirrors the backend's IWhatsAppEngine MessageType). The backend
// normalizes raw engine tokens at the adapter boundary (#265/#270), so persisted rows, the
// message.received/sent payloads, and the websocket all use these values.
export const MESSAGE_TYPES = [
  'text',
  'image',
  'video',
  'audio',
  'voice',
  'document',
  'sticker',
  'location',
  'contact',
  'poll',
  'call',
  'revoked',
  'masked',
  'unknown',
] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

/** Coerce an arbitrary string (e.g. a raw websocket payload field) to a known MessageType. */
export function asMessageType(value: string | undefined): MessageType {
  return (MESSAGE_TYPES as readonly string[]).includes(value ?? '') ? (value as MessageType) : 'unknown';
}

export interface ChatMessage {
  id: string;
  waMessageId?: string;
  chatId: string;
  /** Chat kind of the source conversation (present on live engine/WS payloads). */
  kind?: ChatKind;
  /**
   * Human-readable name of the message's sender. For a group this is the participant who posted
   * (their pushName/contact name); the chat view uses it to label who said what, like WhatsApp. Null
   * on legacy rows or when the engine could not resolve a name.
   */
  chatName?: string;
  /**
   * Stable sender identity for a group message: the participant JID who actually posted (`from` is
   * the group JID). Present on live/engine payloads and on rows persisted after the column was
   * added; absent on 1:1 messages, outgoing echoes, and legacy rows.
   */
  author?: string;
  from: string;
  to: string;
  body: string;
  type: MessageType;
  direction: 'incoming' | 'outgoing';
  status: 'pending' | 'sent' | 'delivered' | 'read' | 'failed';
  timestamp?: number;
  createdAt: string;
  metadata?: {
    media?: { mimetype: string; filename?: string; data?: string; omitted?: boolean; sizeBytes?: number; url?: string };
    quotedMessage?: { id: string; body: string };
    reactions?: Record<string, string>;
    call?: { video: boolean; missed: boolean };
  };
}

// Live WhatsApp message from the engine history endpoint (not a persisted DB row): it carries `fromMe`
// instead of `direction`/`status`. Used to backfill a chat thread the gateway never captured live.
export interface EngineHistoryMessage {
  id: string;
  chatId: string;
  from: string;
  to: string;
  body: string;
  type: string;
  timestamp: number;
  fromMe?: boolean;
  media?: { mimetype: string; filename?: string; data?: string };
  /** Sender in a group: `from` is the group JID, so this participant WID is the real poster. */
  author?: string;
  /** Best-effort sender contact (sync cache); its name labels the poster in a group thread. */
  contact?: { id?: string; name?: string; pushName?: string };
}

// Mirrors the backend engine Channel / ChannelMessage (GET /sessions/:id/channels[/:id/messages]).
export interface Channel {
  id: string;
  name: string;
  subscriberCount?: number;
  inviteCode?: string;
  verified?: boolean;
}

export interface ChannelMessage {
  id: string;
  body: string;
  timestamp: number;
  hasMedia: boolean;
  mediaUrl?: string;
}

// Mirrors the backend engine Status / IWhatsAppEngine status methods (GET /sessions/:id/status).
export interface StatusUpdate {
  id: string;
  contact: { id: string; name?: string; pushName?: string };
  type: 'text' | 'image' | 'video';
  caption?: string;
  mediaUrl?: string;
  backgroundColor?: string;
  font?: number;
  timestamp: string;
  expiresAt: string;
}

export interface ContactStatusGroup {
  contact: { id: string; name?: string; pushName?: string };
  items: StatusUpdate[];
  latest: string;
}

// Minimal contact type for the recipient picker; the backend GET /sessions/:id/contacts
// returns a Contact array; fields beyond id are optional.
export interface Contact {
  id: string;
  name?: string;
  pushName?: string;
  number?: string;
}

export interface SendMediaPayload {
  base64?: string;
  url?: string;
  mimetype?: string;
  filename?: string;
  caption?: string;
}

// Payloads below mirror the backend DTOs in src/modules/message/dto (raw bodies, no envelope).
export interface SendLocationPayload {
  chatId: string;
  latitude: number;
  longitude: number;
  description?: string;
  address?: string;
}

export interface SendContactPayload {
  chatId: string;
  contactName: string;
  contactNumber: string;
}

export interface SendPollPayload {
  chatId: string;
  name: string;
  options: string[];
  allowMultipleAnswers?: boolean;
}

export interface ForwardMessagePayload {
  fromChatId: string;
  toChatId: string;
  messageId: string;
}

// Media block of a single bulk message (BulkMediaDto — no caption; caption sits next to it).
export interface BulkMediaPayload {
  url?: string;
  base64?: string;
  mimetype?: string;
  filename?: string;
  ptt?: boolean;
}

export interface BulkMessageItem {
  chatId: string;
  type: 'text' | 'image' | 'video' | 'audio' | 'document';
  content: {
    text?: string;
    image?: BulkMediaPayload;
    video?: BulkMediaPayload;
    audio?: BulkMediaPayload;
    document?: BulkMediaPayload;
    caption?: string;
  };
  variables?: Record<string, string>;
}

export interface SendBulkPayload {
  batchId?: string;
  messages: BulkMessageItem[];
  options?: {
    delayBetweenMessages?: number;
    randomizeDelay?: boolean;
    stopOnError?: boolean;
  };
}

/** 202 response of POST send-bulk — the batch is processing asynchronously; poll getBatchStatus. */
export interface BulkBatchResponse {
  batchId: string;
  status: string;
  totalMessages: number;
  estimatedCompletionTime?: string;
  statusUrl: string;
}

export type BatchStatus = 'pending' | 'processing' | 'completed' | 'cancelled' | 'failed';

export interface BatchProgress {
  total: number;
  sent: number;
  failed: number;
  pending: number;
  cancelled: number;
}

export interface BatchMessageResult {
  chatId: string;
  status: 'pending' | 'sent' | 'failed' | 'cancelled';
  messageId?: string;
  error?: { code: string; message: string };
  sentAt?: string;
}

export interface BatchSummary {
  batchId: string;
  status: BatchStatus;
  progress: BatchProgress;
  createdAt: string;
  /** People a stopped batch never tried. */
  remaining: number;
}

/** GET batch/:batchId shape; the cancel endpoint returns the same minus results/timestamps. */
export interface BatchStatusResponse {
  batchId: string;
  status: BatchStatus;
  progress: BatchProgress;
  results?: BatchMessageResult[];
  startedAt?: string;
  completedAt?: string;
}

export interface HealthStatus {
  status: 'ok' | 'error';
  timestamp?: string;
  /** Running backend version (from package.json) — read live so the sidebar never shows a stale build. */
  version?: string;
  details?: {
    database?: { status: string };
    redis?: { status: string };
    queue?: { status: string };
  };
}

export interface InfraStatus {
  // `builtIn` = Artha's own bundled container is actually running and backing this service (live),
  // not just the saved intent — falls back to the saved flag when Docker is unavailable. (#488)
  database: { connected: boolean; type: string; host: string; builtIn: boolean };
  redis: { enabled: boolean; connected: boolean; host: string; port: number; builtIn: boolean };
  queue: {
    enabled: boolean;
    webhooks: { pending: number; completed: number; failed: number };
  };
  storage: { type: 'local' | 's3'; path?: string; bucket?: string; builtIn: boolean; s3Available?: boolean };
  engine: {
    type: string;
    headless: boolean;
    // whatsapp-web.js only: the actual WhatsApp Web build in use (distinct from the library version)
    // and how it was chosen. (#488)
    webVersion?: string | null;
    webVersionSource?: 'pinned' | 'auto' | 'native';
  };
}

// Saved infrastructure config (from data/.env.generated) used to hydrate the form.
// Secrets are never returned — `*Set` flags indicate whether a value is stored.
export interface SavedConfig {
  database: {
    type: 'sqlite' | 'postgres';
    builtIn: boolean;
    host: string;
    port: string;
    username: string;
    database: string;
    schema: string;
    poolSize: number;
    sslEnabled: boolean;
    sslRejectUnauthorized: boolean;
    passwordSet: boolean;
  };
  redis: { enabled: boolean; builtIn: boolean; host: string; port: string; passwordSet: boolean };
  queue: { enabled: boolean };
  storage: {
    type: 'local' | 's3';
    builtIn: boolean;
    localPath: string;
    s3Bucket: string;
    s3Region: string;
    s3Endpoint: string;
    s3CredentialsSet: boolean;
  };
  engine: {
    type: string;
    headless: boolean;
    sessionDataPath: string;
    browserArgs: string;
    cloudApiAccessTokenSet: boolean;
    cloudApiPhoneNumberId: string;
    cloudApiWabaId: string;
    cloudApiAppSecretSet: boolean;
    cloudApiVerifyToken: string;
    cloudApiGraphVersion: string;
  };
  /** Server-side warnings to show above the form (REL-02). */
  warnings?: string[];
}

export interface SaveConfigPayload {
  database?: {
    type: 'sqlite' | 'postgres';
    builtIn?: boolean;
    host?: string;
    port?: string;
    username?: string;
    password?: string;
    database?: string;
    schema?: string;
    poolSize?: number;
    sslEnabled?: boolean;
    sslRejectUnauthorized?: boolean;
  };
  redis?: {
    enabled?: boolean;
    builtIn?: boolean;
    host?: string;
    port?: string;
    password?: string;
  };
  queue?: {
    enabled?: boolean;
  };
  storage?: {
    type: 'local' | 's3';
    builtIn?: boolean;
    localPath?: string;
    s3Bucket?: string;
    s3Region?: string;
    s3AccessKey?: string;
    s3SecretKey?: string;
    s3Endpoint?: string;
  };
  engine?: {
    type?: string;
    headless?: boolean;
    sessionDataPath?: string;
    browserArgs?: string;
    cloudApiAccessToken?: string;
    cloudApiPhoneNumberId?: string;
    cloudApiWabaId?: string;
    cloudApiAppSecret?: string;
    cloudApiVerifyToken?: string;
    cloudApiGraphVersion?: string;
  };
}

export interface Settings {
  general: { apiBaseUrl: string; autoReconnect: boolean; debugMode: boolean };
  api: { rateLimit: number; rateLimitWindow: number; enableDocs: boolean };
  notifications: { emailEnabled: boolean; notificationEmail: string; webhookAlerts: boolean };
}

// Global message search (mirrors the backend GET /search contract from #664).
// `timestamp` is epoch-seconds (the messages column is seconds, not ms); `dateFrom`/`dateTo`
// are epoch-ms on the wire — see `dateFrom`/`dateTo` JSDoc below.
export interface SearchParams {
  q: string;
  sessionId?: string;
  chatId?: string;
  direction?: string;
  type?: string;
  from?: string;
  /** Epoch-ms lower bound (inclusive) — the backend binds against messages.timestamp (/1000). */
  dateFrom?: number;
  /** Epoch-ms upper bound (inclusive). */
  dateTo?: number;
  limit?: number;
  offset?: number;
}

export interface SearchHit {
  messageId: string;
  waMessageId: string;
  sessionId: string;
  chatId: string;
  body: string;
  /** Provider-generated excerpt with `<mark>` highlight markers — render as text, never as HTML. */
  snippet: string;
  /** Epoch-seconds (mirrors the persisted messages.timestamp column). */
  timestamp: number;
  type: string;
  direction: string;
  from: string;
  score?: number;
}

export interface SearchResults {
  hits: SearchHit[];
  total: number;
  tookMs: number;
  provider: string;
}

// =============================================================================
// API Client
// =============================================================================

/** True only when the server refuses the key itself; a network failure never logs the user out. */
async function apiKeyRejected(apiKey: string | null): Promise<boolean> {
  if (!apiKey) return true;
  try {
    const res = await fetch(`${API_BASE_URL}/auth/validate`, { method: 'POST', headers: { 'X-API-Key': apiKey } });
    return res.status === 401;
  } catch {
    return false;
  }
}

export async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const url = `${API_BASE_URL}${endpoint}`;

  // Get API key from sessionStorage for authentication
  const apiKey = sessionStorage.getItem('artha_api_key');

  // For FormData (file uploads) let the browser set multipart/form-data + boundary itself.
  const isFormData = options.body instanceof FormData;
  const headers: HeadersInit = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(apiKey ? { 'X-API-Key': apiKey } : {}),
    ...options.headers,
  };

  const response = await fetch(url, { ...options, headers });

  // A 401 can also come from a third party passed through (e.g. an expired Google sign-in), so only
  // a key that /auth/validate itself refuses logs the user out; any other 401 is shown as an error.
  if (response.status === 401 && (await apiKeyRejected(apiKey))) {
    // The stored API key is invalid/expired/revoked — clear it and return to login
    // so the user isn't stuck on a dashboard that 401s every request.
    sessionStorage.removeItem('artha_api_key');
    if (typeof window !== 'undefined') {
      window.location.assign('/');
      // The page is navigating away — halt this request's promise chain so callers neither
      // throw the generic error below (flashing a toast) nor receive an undefined payload.
      return new Promise<T>(() => {});
    }
  }

  if (!response.ok) {
    // On a non-JSON body (e.g. a reverse-proxy 502/503 HTML page) fall through to `HTTP <status>`
    // rather than statusText: the status code is what the toast connection-lost de-dup matches on,
    // and statusText is empty over HTTP/2 anyway.
    const error = await response.json().catch(() => ({}));
    // Carry the HTTP status on the Error (message unchanged, so the toast de-dup still matches) so
    // callers can tell apart a permission 403 from a real server 5xx instead of guessing from text.
    // Carry the machine `code` too: the gateway's stable codes (SESSION_LOGOUT_INCOMPLETE,
    // SESSION_NAME_TEARDOWN_PENDING, …) drive specific recovery UI, and a reverse-proxy 502 that
    // never reached the gateway carries no code at all — that distinction is exactly what the unlink
    // classifier keys on instead of fragile message heuristics.
    const rawMsg = Array.isArray(error.message)
      ? error.message.join(', ')
      : error.message || error.error || `HTTP ${response.status}`;
    const err = new Error(rawMsg) as Error & {
      status?: number;
      code?: string;
      errors?: unknown[];
    };
    err.status = response.status;
    if (typeof error.code === 'string') err.code = error.code;
    if (Array.isArray(error.errors)) err.errors = error.errors; // each names its field, for a form to mark
    throw err;
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json();
}

/**
 * Like {@link request} for a FormData POST, but reports upload progress (0-100) through `onProgress`;
 * fetch cannot. Same headers, error shape and logout-on-dead-key as {@link request}.
 */
export function uploadWithProgress<T>(endpoint: string, form: FormData, onProgress?: (percent: number) => void): Promise<T> {
  const apiKey = sessionStorage.getItem('artha_api_key');
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE_URL}${endpoint}`);
    if (apiKey) xhr.setRequestHeader('X-API-Key', apiKey);
    xhr.upload.onprogress = e => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onerror = () => reject(new Error('Network error while uploading'));
    xhr.onload = () => {
      void (async () => {
        let body: { message?: string | string[]; error?: string } = {};
        try {
          body = JSON.parse(xhr.responseText || '{}') as typeof body;
        } catch {
          // Not JSON (e.g. a proxy error page): fall through to HTTP <status>.
        }
        if (xhr.status === 401 && (await apiKeyRejected(apiKey))) {
          sessionStorage.removeItem('artha_api_key');
          window.location.assign('/');
          return;
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          const msg = Array.isArray(body.message) ? body.message.join(', ') : body.message || body.error;
          const err = new Error(msg || `HTTP ${xhr.status}`) as Error & { status?: number };
          err.status = xhr.status;
          reject(err);
          return;
        }
        resolve(body as T);
      })();
    };
    xhr.send(form);
  });
}

/** Like {@link request} but returns the raw response text — e.g. a plugin's HTML config-UI bundle. */
async function requestText(endpoint: string): Promise<string> {
  const apiKey = sessionStorage.getItem('artha_api_key');
  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    headers: { ...(apiKey ? { 'X-API-Key': apiKey } : {}) },
  });

  if (response.status === 401 && (await apiKeyRejected(apiKey))) {
    sessionStorage.removeItem('artha_api_key');
    if (typeof window !== 'undefined') {
      window.location.assign('/');
      return new Promise<string>(() => {});
    }
  }

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.message || `HTTP ${response.status}`);
  }

  return response.text();
}

/** Like {@link request} but returns a Blob — e.g. for status media downloads. */
export async function requestBlob(endpoint: string, options: RequestInit = {}): Promise<Blob> {
  const url = `${API_BASE_URL}${endpoint}`;

  // Get API key from sessionStorage for authentication
  const apiKey = sessionStorage.getItem('artha_api_key');

  const headers: HeadersInit = {
    ...(apiKey ? { 'X-API-Key': apiKey } : {}),
  };

  const response = await fetch(url, { ...options, headers });

  if (response.status === 401 && (await apiKeyRejected(apiKey))) {
    // The stored API key is invalid/expired/revoked — clear it and return to login
    sessionStorage.removeItem('artha_api_key');
    if (typeof window !== 'undefined') {
      window.location.assign('/');
      // Halt this request's promise chain so callers neither throw nor receive an undefined payload.
      return new Promise<Blob>(() => {});
    }
  }

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    const err = new Error(error.message || `HTTP ${response.status}`) as Error & { status?: number };
    err.status = response.status;
    throw err;
  }

  return response.blob();
}

// =============================================================================
// Session API
// =============================================================================

export const sessionApi = {
  list: () => request<Session[]>('/sessions'),
  get: (id: string) => request<Session>(`/sessions/${id}`),
  create: (
    name: string,
    engineType?: string,
    cloudApiConfig?: { accessToken?: string; phoneNumberId?: string; wabaId?: string },
  ) =>
    request<Session>('/sessions', {
      method: 'POST',
      body: JSON.stringify({
        name,
        ...(engineType ? { engineType } : {}),
        ...(cloudApiConfig?.accessToken || cloudApiConfig?.phoneNumberId
          ? { config: { cloudApi: cloudApiConfig } }
          : {}),
      }),
    }),
  delete: (id: string) => request<void>(`/sessions/${id}`, { method: 'DELETE' }),
  start: (id: string) => request<Session>(`/sessions/${id}/start`, { method: 'POST' }),
  stop: (id: string) => request<Session>(`/sessions/${id}/stop`, { method: 'POST' }),
  logout: (id: string) => request<Session>(`/sessions/${id}/logout`, { method: 'POST' }),
  forceKill: (id: string) => request<Session>(`/sessions/${id}/force-kill`, { method: 'POST' }),
  getQR: (id: string) => request<{ qrCode: string; status: string }>(`/sessions/${id}/qr`),
  requestPairingCode: (id: string, phoneNumber: string) =>
    request<{ pairingCode: string; status: string }>(`/sessions/${id}/pairing-code`, {
      method: 'POST',
      body: JSON.stringify({ phoneNumber }),
    }),
  getStats: () => request<SessionStats>('/sessions/stats/overview'),
  getGroups: (id: string) =>
    request<{ id: string; name: string; linkedParentJID?: string | null }[]>(`/sessions/${id}/groups`),
  getChats: (id: string) => request<Chat[]>(`/sessions/${id}/chats`),
  markChatRead: (id: string, chatId: string) =>
    request<{ success: boolean }>(`/sessions/${id}/chats/read`, {
      method: 'POST',
      body: JSON.stringify({ chatId }),
    }),
  markChatUnread: (id: string, chatId: string) =>
    request<{ success: boolean }>(`/sessions/${id}/chats/unread`, {
      method: 'POST',
      body: JSON.stringify({ chatId }),
    }),
  // omitMedia: attachments come back as `media.url` and are fetched one by one (getMessageMediaBlob)
  // when their bubble scrolls into view, instead of every attachment riding inline in this list.
  getChatMessages: (id: string, chatId: string, limit = 100) =>
    request<{ messages: ChatMessage[]; total: number }>(
      `/sessions/${id}/messages?chatId=${encodeURIComponent(chatId)}&limit=${limit}&omitMedia=true`,
    ),
  /** Every stored message of this number as one .xlsx. */
  exportMessages: (id: string) => requestBlob(`/sessions/${id}/messages/export`),
  getMessageMediaBlob: (id: string, messageId: string) =>
    requestBlob(`/sessions/${id}/messages/${encodeURIComponent(messageId)}/media`),
  // Live history straight from WhatsApp (bypasses the DB) — backfills a thread the gateway never
  // captured, e.g. a freshly paired session whose persisted store is still empty.
  // includeMedia downloads the media payload (base64) for history messages so stickers/images/
  // video/voice render instead of collapsing to an empty timestamp-only bubble.
  getChatHistory: (id: string, chatId: string, limit = 100, includeMedia = false) =>
    request<EngineHistoryMessage[]>(
      `/sessions/${id}/messages/${encodeURIComponent(chatId)}/history?limit=${limit}${
        includeMedia ? '&includeMedia=true' : ''
      }`,
    ),
  getSubscribedChannels: (id: string) => request<Channel[]>(`/sessions/${id}/channels`),
  getChannelMessages: (id: string, channelId: string, limit = 50) =>
    request<ChannelMessage[]>(`/sessions/${id}/channels/${encodeURIComponent(channelId)}/messages?limit=${limit}`),
  getContactStatuses: (id: string) => request<{ statuses: StatusUpdate[] }>(`/sessions/${id}/status`),
  getStatusMediaBlob: (id: string, statusId: string) =>
    requestBlob(`/sessions/${id}/status/${encodeURIComponent(statusId)}/media`),
  postTextStatus: (
    id: string,
    text: string,
    recipients?: string[],
    extra?: { backgroundColor?: string; font?: number },
  ) =>
    request(`/sessions/${id}/status/send-text`, {
      method: 'POST',
      body: JSON.stringify({ text, recipients, ...extra }),
    }),
  postImageStatus: (
    id: string,
    image: { url?: string; base64?: string; mimetype?: string },
    recipients?: string[],
    caption?: string,
  ) =>
    request(`/sessions/${id}/status/send-image`, {
      method: 'POST',
      body: JSON.stringify({ image, recipients, caption }),
    }),
};

// =============================================================================
// Webhook API
// =============================================================================

export const webhookApi = {
  listBySession: (sessionId: string) => request<Webhook[]>(`/sessions/${sessionId}/webhooks`),
  listAll: () => request<Webhook[]>('/webhooks'),
  get: (sessionId: string, id: string) => request<Webhook>(`/sessions/${sessionId}/webhooks/${id}`),
  create: (sessionId: string, data: { url: string; events: string[]; filters?: WebhookFilters | null }) =>
    request<Webhook>(`/sessions/${sessionId}/webhooks`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (sessionId: string, id: string, data: Partial<Webhook>) =>
    request<Webhook>(`/sessions/${sessionId}/webhooks/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  delete: (sessionId: string, id: string) =>
    request<void>(`/sessions/${sessionId}/webhooks/${id}`, { method: 'DELETE' }),
  test: (sessionId: string, id: string) =>
    request<{ success: boolean; statusCode?: number; error?: string }>(`/sessions/${sessionId}/webhooks/${id}/test`, {
      method: 'POST',
    }),
};

// =============================================================================
// Template API
// =============================================================================

export const templateApi = {
  list: (sessionId: string) => request<MessageTemplate[]>(`/sessions/${sessionId}/templates`),
  get: (sessionId: string, id: string) => request<MessageTemplate>(`/sessions/${sessionId}/templates/${id}`),
  create: (sessionId: string, data: TemplatePayload) =>
    request<MessageTemplate>(`/sessions/${sessionId}/templates`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (sessionId: string, id: string, data: Partial<TemplatePayload>) =>
    request<MessageTemplate>(`/sessions/${sessionId}/templates/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  delete: (sessionId: string, id: string) =>
    request<void>(`/sessions/${sessionId}/templates/${id}`, { method: 'DELETE' }),
};

// =============================================================================
// Contact API
// =============================================================================

export interface CheckNumberResponse {
  number: string;
  exists: boolean;
  /** Engine-canonical WhatsApp id for the number (e.g. `…@c.us` or `…@lid`), or null if unregistered. */
  whatsappId: string | null;
}

export interface ProfilePictureResponse {
  /** Signed CDN URL for the contact/group picture, or null when hidden / unavailable. */
  url: string | null;
}

export const contactApi = {
  list: (sessionId: string) => request<Contact[]>(`/sessions/${sessionId}/contacts`),
  checkNumber: (sessionId: string, number: string) =>
    request<CheckNumberResponse>(`/sessions/${sessionId}/contacts/check/${encodeURIComponent(number)}`),
  // Returns the contact/group profile picture URL. Both engines return null when the user hid their
  // picture or has none. The URL is a signed WhatsApp CDN link that expires in a few hours, so the
  // dashboard caches it for an hour (see useProfilePicture) and re-fetches on expiry.
  profilePicture: (sessionId: string, contactId: string) =>
    request<ProfilePictureResponse>(`/sessions/${sessionId}/contacts/${encodeURIComponent(contactId)}/profile-picture`),
  // Best-effort resolution of a contact id (e.g. an @lid privacy id) to its phone number (MSISDN
  // digits), or null when the engine can't map it. Cached a day by useResolvedPhone.
  resolvePhone: (sessionId: string, contactId: string) =>
    request<{ contactId: string; phone: string | null }>(
      `/sessions/${sessionId}/contacts/${encodeURIComponent(contactId)}/phone`,
    ),
  // Batch-resolve profile picture URLs for a whole sidebar in ONE request — the per-chat burst of
  // parallel single fetches exhausts the per-IP throttle (429s). Engine lookups run 3 at a time
  // server-side; ids beyond the backend's 50-id cap are dropped client-side too.
  profilePictures: (sessionId: string, contactIds: string[]) =>
    request<{ pictures: Record<string, string | null> }>(
      `/sessions/${sessionId}/contacts/profile-pictures?ids=${contactIds
        .slice(0, 50)
        .map(encodeURIComponent)
        .join(',')}`,
    ),
};

// =============================================================================
// API Key API
// =============================================================================

/** A key for the chosen pages only, in a new empty workspace that closes by itself. The key is returned once. */
export const trialApi = {
  start: (data: { name: string; role: string; pages: string[]; expiresAt: string }) =>
    request<{ apiKey: string; expiresAt: string; workspace: string }>('/trials', jsonBody('POST', data)),
};

export const apiKeyApi = {
  list: () => request<ApiKey[]>('/auth/api-keys'),
  get: (id: string) => request<ApiKey>(`/auth/api-keys/${id}`),
  create: (data: {
    name: string;
    role: string;
    allowedIps?: string[];
    allowedSessions?: string[];
    expiresAt?: string;
    businessId?: string;
    allowedFeatures?: string[];
  }) =>
    request<ApiKey>('/auth/api-keys', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (id: string, data: Partial<ApiKey>) =>
    request<ApiKey>(`/auth/api-keys/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  delete: (id: string) => request<void>(`/auth/api-keys/${id}`, { method: 'DELETE' }),
  revoke: (id: string) => request<ApiKey>(`/auth/api-keys/${id}/revoke`, { method: 'POST' }),
  exportAll: () => request<AllCredentialsExport>('/auth/api-keys/export-all'),
  importAll: (file: AllCredentialsExport) =>
    request<{
      socialAccounts: number;
      integrations: number;
      aiSecrets: string[];
      envOnly: string[];
      skipped: string[];
    }>('/auth/api-keys/import-all', { method: 'POST', body: JSON.stringify(file) }),
};

/** AI Workforce price list: public read (for the brochure), super-admin save. */
export interface WorkforceHireRow {
  id: string;
  partnerId: string | null;
  customerBusinessId: string;
  customerName: string | null;
  agentId: string;
  agentName: string;
  keyPrefix: string;
  days: number;
  price: number;
  setupFee: number;
  wholesaleCharged: number;
  startsAt: string;
  endsAt: string;
  stoppedAt: string | null;
  status: 'active' | 'expired' | 'stopped';
  source: 'purchase' | 'growth_plan' | 'admin' | 'direct';
  requestId: string | null;
  limits: Record<string, number> | null;
  /** Usage caps the super admin set for this hire alone (enforced). */
  adminLimits: Caps | null;
}

export interface Paged<T> {
  items: T[];
  total: number;
}

export interface WorkforceHireQuery {
  partnerId?: string;
  status?: 'active' | 'expired' | 'stopped';
  agentId?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface WorkforceUsage {
  hireId: string;
  agentId: string;
  limits: Record<string, number>;
  /** The super admin's caps in force (hire, else partner, else price list): enforced. */
  caps: Caps;
  used: Record<string, number>;
  period: { today: string; cycleStart: string; cycleEnd: string };
}

export interface WorkforceOverview {
  partner: { id: string; name: string; isActive: boolean; maxCustomers: number };
  period: '7d' | '30d' | '90d';
  customers: number;
  hires: { active: number; expired: number; stopped: number; new: number };
  activeByAgent: { agentId: string; hires: number }[];
  walletBalance: number;
  spent: number;
  credited: number;
  requests: number;
  errors: number;
  lifetimeApiCalls: number;
  lastUsedAt: string | null;
  hiresPerDay: { day: string; hires: number }[];
}

export interface WorkforceActivityRow {
  id: string;
  createdAt: string;
  action: string;
  severity: 'info' | 'warn' | 'error';
  apiKeyId: string | null;
  apiKeyName: string | null;
  method: string | null;
  path: string | null;
  statusCode: number | null;
  durationMs: number | null;
  error: string | null;
}

export interface WorkforceCustomerRow {
  businessId: string;
  partnerId: string;
  name: string;
  externalId: string | null;
  createdAt: string;
}

export interface WorkforcePartnerInput {
  name?: string;
  contact?: string | null;
  maxCustomers?: number;
  discountPct?: number;
  agentPrices?: Record<string, number> | null;
  allowedAgents?: string[] | null;
  /** Usage caps per agent id for this partner's hires, over the price list's. */
  agentLimits?: Record<string, Caps> | null;
  isActive?: boolean;
}

export interface WorkforcePartnerRow extends Required<WorkforcePartnerInput> {
  id: string;
  businessId: string;
  createdAt: string;
  walletBalance: number;
  customerCount: number;
  activeHires: number;
}

export interface IssuedKey {
  id: string;
  key: string;
  keyPrefix: string;
}

const jsonBody = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) });
/** ?a=1&b=x from the set (non-empty) values. */
const toQuery = (q: object) => {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  const s = params.toString();
  return s ? `?${s}` : '';
};

export const workforceApi = {
  getCatalog: () => request<{ catalog: WorkforceCatalog | null }>('/ai-workforce/public/catalog'),
  saveCatalog: (catalog: WorkforceCatalog) =>
    request<WorkforceCatalog>('/ai-workforce/catalog', jsonBody('PUT', catalog)),

  getBilling: () => request<{ enabled: boolean }>('/ai-workforce/billing'),
  setBilling: (enabled: boolean) =>
    request<{ enabled: boolean }>('/ai-workforce/billing', jsonBody('PUT', { enabled })),
  hires: (q: WorkforceHireQuery = {}) => request<Paged<WorkforceHireRow>>(`/ai-workforce/hires${toQuery(q)}`),
  hireUsage: (id: string) => request<WorkforceUsage>(`/ai-workforce/hires/${id}/usage`),
  hire: (data: { customerId: string; agentId: string; days: number; price: number; setupFee: number }) =>
    request<{ hire: WorkforceHireRow; apiKey: string; notice?: string }>('/ai-workforce/hires', jsonBody('POST', data)),
  editHire: (id: string, data: { price?: number; endsAt?: string; limits?: Caps | null }) =>
    request<WorkforceHireRow>(`/ai-workforce/hires/${id}`, jsonBody('PUT', data)),
  newHireKey: (id: string) => request<{ apiKey: string }>(`/ai-workforce/hires/${id}/key`, { method: 'POST' }),
  renewHire: (id: string) => request<WorkforceHireRow>(`/ai-workforce/hires/${id}/renew`, { method: 'POST' }),
  stopHire: (id: string) => request<WorkforceHireRow>(`/ai-workforce/hires/${id}/stop`, { method: 'POST' }),

  partners: () => request<WorkforcePartnerRow[]>('/ai-workforce/partners'),
  partnerOverview: (id: string, period: '7d' | '30d' | '90d') =>
    request<WorkforceOverview>(`/ai-workforce/partners/${id}/overview${toQuery({ period })}`),
  partnerActivity: (id: string, q: { severity?: string; q?: string; from?: string; limit?: number; offset?: number }) =>
    request<Paged<WorkforceActivityRow>>(`/ai-workforce/partners/${id}/activity${toQuery(q)}`),
  partnerLedger: (id: string, q: { limit?: number; offset?: number }) =>
    request<Paged<WalletTx>>(`/ai-workforce/partners/${id}/ledger${toQuery(q)}`),
  partnerCustomers: (id: string, q: { externalId?: string; limit?: number; offset?: number } = {}) =>
    request<WorkforceCustomerRow[]>(`/ai-workforce/partners/${id}/customers${toQuery(q)}`),
  createPartner: (data: WorkforcePartnerInput & { name: string }) =>
    request<{ partner: WorkforcePartnerRow; apiKey: IssuedKey }>('/ai-workforce/partners', jsonBody('POST', data)),
  updatePartner: (id: string, data: WorkforcePartnerInput) =>
    request<WorkforcePartnerRow>(`/ai-workforce/partners/${id}`, jsonBody('PUT', data)),
  newPartnerKey: (id: string) => request<IssuedKey>(`/ai-workforce/partners/${id}/keys`, { method: 'POST' }),
};

// =============================================================================
// Audit/Logs API
// =============================================================================

export const auditApi = {
  list: (params?: {
    action?: string;
    severity?: string;
    search?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  }) => {
    const query = new URLSearchParams();
    if (params?.action) query.set('action', params.action);
    if (params?.severity) query.set('severity', params.severity);
    if (params?.search) query.set('search', params.search);
    if (params?.from) query.set('from', params.from);
    if (params?.to) query.set('to', params.to);
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.offset) query.set('offset', String(params.offset));
    const queryStr = query.toString();
    return request<{ data: AuditLog[]; total: number }>(`/audit${queryStr ? `?${queryStr}` : ''}`);
  },
};

// =============================================================================
// Message API
// =============================================================================

export const messageApi = {
  sendText: (sessionId: string, chatId: string, text: string) =>
    request<MessageResponse>(`/sessions/${sessionId}/messages/send-text`, {
      method: 'POST',
      body: JSON.stringify({ chatId, text }),
    }),
  /** The business's WhatsApp catalog: a catalog message on Cloud API, the wa.me/c link elsewhere. */
  sendCatalog: (sessionId: string, chatId: string, body?: string) =>
    request<MessageResponse>(`/sessions/${sessionId}/messages/send-catalog`, {
      method: 'POST',
      body: JSON.stringify({ chatId, body }),
    }),
  sendImage: (sessionId: string, chatId: string, url: string, caption?: string) =>
    request<MessageResponse>(`/sessions/${sessionId}/messages/send-image`, {
      method: 'POST',
      body: JSON.stringify({ chatId, url, caption }),
    }),
  sendVideo: (sessionId: string, chatId: string, url: string, caption?: string) =>
    request<MessageResponse>(`/sessions/${sessionId}/messages/send-video`, {
      method: 'POST',
      body: JSON.stringify({ chatId, url, caption }),
    }),
  sendAudio: (sessionId: string, chatId: string, url: string) =>
    request<MessageResponse>(`/sessions/${sessionId}/messages/send-audio`, {
      method: 'POST',
      body: JSON.stringify({ chatId, url }),
    }),
  sendDocument: (sessionId: string, chatId: string, url: string, filename?: string) =>
    request<MessageResponse>(`/sessions/${sessionId}/messages/send-document`, {
      method: 'POST',
      body: JSON.stringify({ chatId, url, filename }),
    }),
  /** A picked file as multipart, up to 100 MB (too big for the base64 JSON body). */
  sendFile: (sessionId: string, chatId: string, file: File, caption?: string) => {
    const form = new FormData();
    form.append('chatId', chatId);
    if (caption) form.append('caption', caption);
    form.append('file', file);
    return request<MessageResponse>(`/sessions/${sessionId}/messages/send-file`, { method: 'POST', body: form });
  },
  sendMedia: (
    sessionId: string,
    chatId: string,
    mediaType: 'image' | 'video' | 'audio' | 'document',
    payload: SendMediaPayload,
  ) =>
    request<MessageResponse>(`/sessions/${sessionId}/messages/send-${mediaType}`, {
      method: 'POST',
      body: JSON.stringify({ chatId, ...payload }),
    }),
  sendLocation: (sessionId: string, data: SendLocationPayload) =>
    request<MessageResponse>(`/sessions/${sessionId}/messages/send-location`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  sendContact: (sessionId: string, data: SendContactPayload) =>
    request<MessageResponse>(`/sessions/${sessionId}/messages/send-contact`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  // Stickers take the same media body as the other send-* endpoints (base64 XOR url + mimetype).
  sendSticker: (sessionId: string, chatId: string, payload: SendMediaPayload) =>
    request<MessageResponse>(`/sessions/${sessionId}/messages/send-sticker`, {
      method: 'POST',
      body: JSON.stringify({ chatId, ...payload }),
    }),
  sendPoll: (sessionId: string, data: SendPollPayload) =>
    request<MessageResponse>(`/sessions/${sessionId}/messages/send-poll`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  forward: (sessionId: string, data: ForwardMessagePayload) =>
    request<MessageResponse>(`/sessions/${sessionId}/messages/forward`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  // Async batch: returns 202 immediately; poll getBatchStatus until a terminal status.
  sendBulk: (sessionId: string, data: SendBulkPayload) =>
    request<BulkBatchResponse>(`/sessions/${sessionId}/messages/send-bulk`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  listBatches: (sessionId: string) => request<BatchSummary[]>(`/sessions/${sessionId}/messages/batches`),
  /** Sends a stopped batch to the people it never tried, as a new batch. */
  sendRest: (sessionId: string, batchId: string) =>
    request<BatchStatusResponse>(`/sessions/${sessionId}/messages/batch/${encodeURIComponent(batchId)}/send-rest`, {
      method: 'POST',
    }),
  getBatchStatus: (sessionId: string, batchId: string) =>
    request<BatchStatusResponse>(`/sessions/${sessionId}/messages/batch/${encodeURIComponent(batchId)}`),
  cancelBatch: (sessionId: string, batchId: string) =>
    request<BatchStatusResponse>(`/sessions/${sessionId}/messages/batch/${encodeURIComponent(batchId)}/cancel`, {
      method: 'POST',
    }),
  reply: (sessionId: string, data: { chatId: string; quotedMessageId: string; text: string }) =>
    request<MessageResponse>(`/sessions/${sessionId}/messages/reply`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  react: (sessionId: string, data: { chatId: string; messageId: string; emoji: string }) =>
    request<void>(`/sessions/${sessionId}/messages/react`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  sendTemplate: (
    sessionId: string,
    data: {
      chatId: string;
      templateId?: string;
      templateName?: string;
      vars?: Record<string, string>;
      variables?: Record<string, string>;
    },
  ) => {
    const payload = {
      chatId: data.chatId,
      ...(data.templateId ? { templateId: data.templateId } : {}),
      ...(data.templateName ? { templateName: data.templateName } : {}),
      vars: data.vars ?? data.variables ?? {},
    };
    return request<MessageResponse>(`/sessions/${sessionId}/messages/send-template`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  delete: (sessionId: string, data: { chatId: string; messageId: string; forEveryone?: boolean }) =>
    request<void>(`/sessions/${sessionId}/messages/delete`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

// =============================================================================
// Search API
// =============================================================================

export const searchApi = {
  search: (params: SearchParams) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== '') query.set(key, String(value));
    });
    return request<SearchResults>(`/search?${query.toString()}`);
  },
};

// =============================================================================
// Health & Infrastructure API
// =============================================================================

export const healthApi = {
  check: () => request<HealthStatus>('/health'),
  ready: () => request<HealthStatus>('/health/ready'),
};

export const infraApi = {
  dbSwitchStatus: () =>
    request<{
      enabled: boolean;
      active: 'render' | 'supabase';
      reason: string;
      expiresAt: string | null;
      autoSwitchAt: string | null;
      showBanner: boolean;
      switching: boolean;
      lastError: string | null;
    }>('/infra/db-switch'),
  dbSwitchNow: () => request<{ message: string }>('/infra/db-switch', { method: 'POST' }),
  getStatus: () => request<InfraStatus>('/infra/status'),
  getConfig: () => request<SavedConfig>('/infra/config'),
  updateConfig: (config: Partial<InfraStatus>) =>
    request<InfraStatus>('/infra/config', {
      method: 'PUT',
      body: JSON.stringify(config),
    }),
  saveConfig: (config: SaveConfigPayload) =>
    request<{ message: string; saved: boolean; envPath: string; profiles: string[] }>('/infra/config', {
      method: 'PUT',
      body: JSON.stringify(config),
    }),
  restart: (profiles?: string[], profilesToRemove?: string[]) =>
    request<{
      message: string;
      restarting: boolean;
      profiles: string[];
      profilesToRemove: string[];
      estimatedTime: number;
    }>('/infra/restart', {
      method: 'POST',
      body: JSON.stringify({ profiles: profiles || [], profilesToRemove: profilesToRemove || [] }),
    }),
  // Readiness, not the plain /infra/health ping. The restart poll must not be able to latch onto the
  // process it just asked to shut down: /infra/health answers 200 for the whole drain and teardown,
  // while /health/ready reports 503 as soon as draining starts and stays 503 until both databases
  // answer. Public (no API key), like /infra/health.
  healthCheck: () => request<{ status: 'ok' | 'error'; details: Record<string, { status: string }> }>('/health/ready'),
  // Data migration: export all Data-DB tables (call while still on the OLD database, before switching),
  // then import after the switch + restart. Used by the DB-switch migration guard so data isn't lost.
  exportData: () =>
    request<{
      exportedAt: string;
      dataDbType: string;
      tables: Record<string, unknown[]>;
      counts: Record<string, number>;
    }>('/infra/export-data'),
  // 200 contract includes the orphan-engine reconciliation result (restartRequired / notices /
  // stopped+failed ids). A 409 (live engines exist for sessions the backup would remove; the error
  // message lists them) is retried by the caller with stopOrphans=true, which stops those engines
  // inside the request. force is deliberately NOT exposed: it leaves the engines writing into the
  // restored tables until a restart — the window stopOrphans exists to close.
  importData: (tables: Record<string, unknown[]>, options?: { stopOrphans?: boolean }) =>
    request<{
      imported: boolean;
      counts?: Record<string, number>;
      message?: string;
      warnings?: string[];
      notices?: string[];
      restartRequired?: boolean;
      orphanedEngines?: string[];
      stoppedOrphanEngines?: string[];
      failedOrphanEngines?: string[];
    }>('/infra/import-data', {
      method: 'POST',
      body: JSON.stringify({ tables, ...options }),
    }),
};

// =============================================================================
// Plugin Types
// =============================================================================

/** Field definition within a plugin's config schema (mirrors the backend PluginConfigField). */
export interface PluginConfigField {
  // 'textarea' is a multi-line string; a field with `enum` renders as a <select>.
  type: 'string' | 'number' | 'boolean' | 'array' | 'object' | 'textarea';
  title?: string;
  description?: string;
  default?: unknown;
  enum?: unknown[];
  required?: boolean;
  secret?: boolean;
  min?: number;
  max?: number;
  pattern?: string;
  items?: PluginConfigField; // array element schema; array-of-rows when items.type === 'object'
  properties?: Record<string, PluginConfigField>; // nested-object fields
}

export interface PluginConfigSchema {
  type: 'object';
  properties: Record<string, PluginConfigField>;
}

export interface PluginI18nText {
  title?: string;
  description?: string;
}
export interface PluginI18nLocale {
  name?: string;
  description?: string;
  config?: Record<string, PluginI18nText>;
}
export type PluginI18n = Record<string, PluginI18nLocale>;

export interface Plugin {
  id: string;
  name: string;
  version: string;
  type: 'engine' | 'storage' | 'queue' | 'auth' | 'extension';
  description?: string;
  author?: string;
  status: 'installed' | 'enabled' | 'disabled' | 'error';
  config: Record<string, unknown>;
  builtIn: boolean;
  provides: string[];
  /** Whether this plugin can host provisioned ingress instances (drives the Instances tab). */
  ingressCapable: boolean;
  /** Declared config fields, when the plugin exposes a schema (drives the dashboard config form). */
  configSchema?: PluginConfigSchema;
  /** When set, the plugin ships a sandboxed-iframe config editor (preferred over configSchema). */
  configUi?: { entry: string; height?: number };
  /** Whether the plugin is scoped to specific sessions (false = global, always runs). */
  sessionScoped: boolean;
  /** Sessions the plugin is activated for; ['*'] = all numbers. */
  activeSessions: string[];
  /** Per-session config overrides, keyed by sessionId (secrets redacted per slice). */
  sessionConfig?: Record<string, Record<string, unknown>>;
  loadedAt?: string;
  enabledAt?: string;
  error?: string;
  i18n?: PluginI18n;
}

export interface Engine {
  id: string;
  name: string;
  enabled: boolean;
  features: string[];
  /** Underlying engine library (e.g. whatsapp-web.js 1.34.7), distinct from the adapter version. */
  library?: { name: string; version: string };
}

/** A remote catalog entry annotated with this instance's install state. */
export interface CatalogPlugin {
  id: string;
  name: string;
  version: string;
  type?: string;
  status?: string;
  description?: string;
  author?: string;
  license?: string;
  keywords?: string[];
  minArthaVersion?: string;
  testedArthaVersion?: string;
  homepage?: string;
  download?: string;
  installed: boolean;
  installedVersion: string | null;
  updateAvailable: boolean;
  i18n?: PluginI18n;
}

// =============================================================================
// Plugins API
// =============================================================================

export const pluginsApi = {
  list: () => request<Plugin[]>('/plugins'),
  get: (id: string) => request<Plugin>(`/plugins/${id}`),
  enable: (id: string) =>
    request<{ success: boolean; message: string }>(`/plugins/${id}/enable`, {
      method: 'POST',
    }),
  disable: (id: string) =>
    request<{ success: boolean; message: string }>(`/plugins/${id}/disable`, {
      method: 'POST',
    }),
  updateConfig: (id: string, config: Record<string, unknown>) =>
    request<{ success: boolean; message: string }>(`/plugins/${id}/config`, {
      method: 'PUT',
      body: JSON.stringify({ config }),
    }),
  /** Set which sessions a session-scoped plugin is activated for (['*'] = all). */
  setSessions: (id: string, sessions: string[]) =>
    request<Plugin>(`/plugins/${id}/sessions`, { method: 'PUT', body: JSON.stringify({ sessions }) }),
  /** Set (or clear, with an empty object) a plugin's config override for one session. */
  updateSessionConfig: (id: string, sessionId: string, config: Record<string, unknown>) =>
    request<{ success: boolean; message: string }>(`/plugins/${id}/config/${encodeURIComponent(sessionId)}`, {
      method: 'PUT',
      body: JSON.stringify({ config }),
    }),
  healthCheck: (id: string) => request<{ healthy: boolean; message?: string }>(`/plugins/${id}/health`),
  install: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<Plugin>('/plugins/install', { method: 'POST', body: form });
  },
  installFromUrl: (url: string) =>
    request<Plugin>('/plugins/install-url', { method: 'POST', body: JSON.stringify({ url }) }),
  updateFromUrl: (id: string, url: string) =>
    request<Plugin>(`/plugins/${id}/update`, { method: 'POST', body: JSON.stringify({ url }) }),
  catalog: () => request<CatalogPlugin[]>('/plugins/catalog'),
  /** Fetch a plugin's sandboxed config-UI entry HTML (the API key stays here, in the parent). */
  getConfigUi: (id: string) => requestText(`/plugins/${id}/config-ui`),
  uninstall: (id: string) => request<{ success: boolean; message: string }>(`/plugins/${id}`, { method: 'DELETE' }),
  getEngines: () => request<Engine[]>('/infra/engines'),
  getCurrentEngine: () => request<{ engineType: string }>('/infra/engines/current'),
};

// =============================================================================
// Plugin instances API (Integration Fabric provisioning; mirrors src/modules/integration)
// =============================================================================

export interface IngressUrl {
  route: string;
  url: string;
}

export interface InstanceView {
  id: string;
  pluginId: string;
  instanceId: string;
  sessionScope: string | null;
  secret: string; // '***' on reads; plaintext once on create/regenerate
  verifyToken: string | null;
  config: Record<string, unknown> | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  ingressUrls: IngressUrl[];
}

export type MintedInstance = InstanceView; // same shape; `secret` carries the plaintext once

export interface CreateInstanceInput {
  instanceId: string;
  sessionScope?: string;
  verifyToken?: string;
  /** Provider-fixed webhook secret (e.g. Chatwoot's). Omit to auto-generate one (shown once). */
  secret?: string;
  config?: Record<string, unknown>;
}

export interface UpdateInstanceInput {
  enabled?: boolean;
  sessionScope?: string;
  config?: Record<string, unknown>;
}

export const pluginInstancesApi = {
  list: (pluginId: string) => request<InstanceView[]>(`/integration/plugins/${pluginId}/instances`),
  create: (pluginId: string, body: CreateInstanceInput) =>
    request<MintedInstance>(`/integration/plugins/${pluginId}/instances`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  regenerateSecret: (pluginId: string, instanceId: string) =>
    request<MintedInstance>(`/integration/plugins/${pluginId}/instances/${instanceId}/regenerate-secret`, {
      method: 'POST',
    }),
  update: (pluginId: string, instanceId: string, body: UpdateInstanceInput) =>
    request<InstanceView>(`/integration/plugins/${pluginId}/instances/${instanceId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  remove: (pluginId: string, instanceId: string) =>
    request<void>(`/integration/plugins/${pluginId}/instances/${instanceId}`, { method: 'DELETE' }),
};

// =============================================================================
// Statistics API (mirrors src/modules/stats)
// =============================================================================

export type StatsPeriod = '24h' | '7d' | '30d';

export interface OverviewStats {
  sessions: { active: number; total: number; byStatus: Record<string, number> };
  messages: { sent: number; received: number; failed: number; today: { sent: number; received: number } };
}

export interface MessageTimeSeriesPoint {
  timestamp: string;
  sent: number;
  received: number;
}

export interface MessageStats {
  timeSeries: MessageTimeSeriesPoint[];
  byType: Record<string, number>;
  bySession: Array<{ sessionId: string; name: string; sent: number; received: number }>;
  topChats: Array<{ chatId: string; chatName?: string | null; messageCount: number }>;
}

export const statsApi = {
  getOverview: () => request<OverviewStats>('/stats/overview'),
  getMessages: (period: StatsPeriod) => request<MessageStats>(`/stats/messages?period=${period}`),
};

// =============================================================================
// Conversations (Shared Inbox)
// =============================================================================

export interface Conversation {
  id: string;
  businessId: string;
  sessionId: string;
  chatId: string;
  chatName: string | null;
  status: string;
  assignedTo: string | null;
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
  unreadCount: number;
  tags: string[] | null;
  createdAt: string;
  updatedAt: string;
}

/** Over the whole inbox, not only the loaded page. */
export type ConversationCounts = Record<'total' | 'open' | 'pending' | 'closed' | 'unread', number>;

export interface BusinessContact {
  id: string;
  businessId: string;
  waContactId: string;
  phone: string | null;
  name: string | null;
  email: string | null;
  notes: string | null;
  tags: string[] | null;
  /** MM-DD */
  birthday?: string | null;
  anniversary?: string | null;
  createdAt: string;
  updatedAt: string;
}

export const conversationApi = {
  list: (params?: { status?: string; sessionId?: string; search?: string; limit?: number; offset?: number }) => {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.sessionId) query.set('sessionId', params.sessionId);
    if (params?.search) query.set('search', params.search);
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.offset) query.set('offset', String(params.offset));
    const qs = query.toString();
    return request<Conversation[]>(`/conversations${qs ? `?${qs}` : ''}`);
  },
  counts: () => request<ConversationCounts>('/conversations/counts'),
  get: (id: string) => request<Conversation>(`/conversations/${id}`),
  update: (id: string, data: Partial<Conversation> & { askRating?: boolean }) =>
    request<Conversation>(`/conversations/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  markRead: (id: string) => request<Conversation>(`/conversations/${id}/read`, { method: 'POST' }),
};

export const businessContactApi = {
  list: (params?: { search?: string; limit?: number; offset?: number }) => {
    const query = new URLSearchParams();
    if (params?.search) query.set('search', params.search);
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.offset) query.set('offset', String(params.offset));
    const qs = query.toString();
    return request<BusinessContact[]>(`/contacts${qs ? `?${qs}` : ''}`);
  },
  get: (id: string) => request<BusinessContact>(`/contacts/${id}`),
  create: (data: Partial<BusinessContact>) =>
    request<BusinessContact>('/contacts', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: Partial<BusinessContact>) =>
    request<BusinessContact>(`/contacts/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  delete: (id: string) => request<void>(`/contacts/${id}`, { method: 'DELETE' }),
};

// =============================================================================
// Workflows
// =============================================================================

export interface WorkflowDefinition {
  id: string;
  businessId: string;
  name: string;
  slug: string;
  description: string | null;
  status: string;
  version: number;
  definition: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  businessId: string;
  status: string;
  failureReason?: string | null;
  triggerData: Record<string, unknown> | null;
  startedAt: string | null;
  completedAt: string | null;
  steps: unknown[];
  createdAt: string;
}

export const workflowApi = {
  list: (params?: { limit?: number; offset?: number }) => {
    const query = new URLSearchParams();
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.offset) query.set('offset', String(params.offset));
    const qs = query.toString();
    return request<WorkflowDefinition[]>(`/workflows${qs ? `?${qs}` : ''}`);
  },
  get: (id: string) => request<WorkflowDefinition>(`/workflows/${id}`),
  create: (data: Partial<WorkflowDefinition>) =>
    request<WorkflowDefinition>('/workflows', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: Partial<WorkflowDefinition>) =>
    request<WorkflowDefinition>(`/workflows/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  publish: (id: string) => request<WorkflowDefinition>(`/workflows/${id}/publish`, { method: 'POST' }),
  disable: (id: string) => request<WorkflowDefinition>(`/workflows/${id}/disable`, { method: 'POST' }),
  delete: (id: string) => request<void>(`/workflows/${id}`, { method: 'DELETE' }),
  listRuns: (params?: { limit?: number; workflowId?: string; status?: string }) => {
    const query = new URLSearchParams();
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.workflowId) query.set('workflowId', params.workflowId);
    if (params?.status) query.set('status', params.status);
    const qs = query.toString();
    return request<WorkflowRun[]>(`/workflows/runs/list${qs ? `?${qs}` : ''}`);
  },
  getRun: (id: string) => request<WorkflowRun>(`/workflows/runs/${id}`),
  cancelRun: (id: string) => request<WorkflowRun>(`/workflows/runs/${id}/cancel`, { method: 'POST' }),
  test: (id: string, data: { sessionId?: string; chatId?: string; messageBody?: string }) =>
    request<WorkflowRun>(`/workflows/${id}/test`, { method: 'POST', body: JSON.stringify(data) }),
  simulateStart: (id: string, data: { sessionId?: string; chatId?: string; messageBody: string }) =>
    request<WorkflowRun>(`/workflows/${id}/simulate`, { method: 'POST', body: JSON.stringify(data) }),
  simulateReply: (runId: string, reply: string) =>
    request<{ outcome: string; run: WorkflowRun }>(`/workflows/runs/${runId}/simulate-reply`, {
      method: 'POST',
      body: JSON.stringify({ reply }),
    }),
  testWebhook: (data: {
    url: string;
    method?: string;
    queryParams?: Array<{ key: string; value: string }> | Record<string, string>;
    headers?: Array<{ key: string; value: string }> | Record<string, string>;
    body?: string | Record<string, unknown>;
    testVariables?: Record<string, string>;
    timeoutMs?: number;
  }) =>
    request<{
      success: boolean;
      statusCode: number;
      statusText: string;
      durationMs: number;
      resolvedUrl: string;
      headers?: Record<string, string>;
      data?: unknown;
      error?: string;
    }>('/workflows/test-webhook', { method: 'POST', body: JSON.stringify(data) }),
  listAgents: () => request<unknown[]>('/workflows/agents/list'),
  listLeads: () => request<Lead[]>('/workflows/leads/list'),
  seedInsuranceWorkflow: () => request<WorkflowDefinition>('/workflows/presets/seed-insurance', { method: 'POST' }),
};

export type LeadStatus =
  'new' | 'qualified' | 'assigned' | 'contacted' | 'in_progress' | 'closed' | 'unassigned' | 'converted' | 'lost';
export type LeadTemperature = 'hot' | 'warm' | 'cold';
export type LeadInterest = 'insurance' | 'mutual_fund' | 'claim_support' | 'general';

export interface Lead {
  id: string;
  leadNumber: string;
  sessionId: string | null;
  chatId: string;
  customerPhone: string;
  customerName: string | null;
  mainService: string;
  selectedService: string;
  productCategory: string | null;
  subProduct: string | null;
  pincode: string;
  city: string | null;
  matchedAgentName: string | null;
  status: LeadStatus;
  metadata: Record<string, unknown> | null;
  contactedAt: string | null;
  createdAt: string;
  updatedAt: string;
  followupSentAt: string | null;
  followupRepliedAt: string | null;
  firstMessage: string | null;
  temperature: LeadTemperature | null;
  interest: LeadInterest | null;
  classifiedBy: 'ai' | 'rules' | 'manual' | null;
  classificationReason: string | null;
}

export interface LeadStats {
  total: number;
  byStatus: Partial<Record<LeadStatus, number>>;
  byTemperature: Partial<Record<LeadTemperature, number>>;
  newSince: number;
  followupSent: number;
}

export const leadApi = {
  page: (params: {
    status?: LeadStatus;
    temperature?: LeadTemperature;
    search?: string;
    limit: number;
    offset: number;
  }) => {
    const qs = new URLSearchParams({ limit: String(params.limit), offset: String(params.offset) });
    if (params.status) qs.set('status', params.status);
    if (params.temperature) qs.set('temperature', params.temperature);
    if (params.search) qs.set('search', params.search);
    return request<{ data: Lead[]; total: number }>(`/workflows/leads/list?${qs}`);
  },
  stats: (since: Date) => request<LeadStats>(`/workflows/leads/stats?since=${encodeURIComponent(since.toISOString())}`),
  updateStatus: (id: string, status: LeadStatus) =>
    request<Lead>(`/workflows/leads/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  updateClassification: (id: string, change: { temperature?: LeadTemperature; interest?: LeadInterest }) =>
    request<Lead>(`/workflows/leads/${encodeURIComponent(id)}/classification`, {
      method: 'PATCH',
      body: JSON.stringify(change),
    }),
  remove: (id: string) =>
    request<{ deleted: true }>(`/workflows/leads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** Erases everything the business stores about the person of this lead, not only the lead. */
  erasePerson: (leadId: string) =>
    request<{ erased: Record<string, number>; optOutKept: boolean }>('/privacy/erase-person', {
      method: 'POST',
      body: JSON.stringify({ leadId }),
    }),
};

// ── AI calling agent ──

export type AiCallStatus =
  | 'queued'
  | 'dialing'
  | 'ringing'
  | 'in_progress'
  | 'completed'
  | 'no_answer'
  | 'busy'
  | 'failed'
  | 'canceled'
  | 'skipped';

export type AiCallOutcome =
  'interested' | 'callback' | 'not_interested' | 'wrong_number' | 'do_not_call' | 'no_conversation';

export interface AiCallTurn {
  role: 'agent' | 'customer';
  text: string;
  at: string;
  language?: string;
  interrupted?: boolean;
}

export interface AiCall {
  id: string;
  agentId: string;
  batchId: string | null;
  leadId: string | null;
  phone: string;
  contactName: string | null;
  channel: 'phone' | 'browser';
  status: AiCallStatus;
  attempts: number;
  nextAttemptAt: string | null;
  startedAt: string | null;
  answeredAt: string | null;
  endedAt: string | null;
  durationSeconds: number;
  language: string | null;
  /** Left out of the call list; `call(id)` has it. */
  transcript?: AiCallTurn[] | null;
  summary: string | null;
  sentiment: 'positive' | 'neutral' | 'negative' | null;
  outcome: AiCallOutcome | null;
  extracted: {
    name?: string | null;
    interest?: string | null;
    need?: string | null;
    pincode?: string | null;
    city?: string | null;
    callbackTime?: string | null;
    notes?: string | null;
    score?: number | null;
    nextStep?: string | null;
  } | null;
  isVerifiedLead: boolean;
  leadTemperature: 'hot' | 'warm' | 'cold' | null;
  whatsappSentAt: string | null;
  error: string | null;
  /** How much of the recorded voice was played to the person; null when the AI talked. */
  heardSeconds?: number | null;
  createdAt: string;
}

export interface VoiceAgent {
  id: string;
  name: string;
  personaName: string;
  companyName: string;
  greeting: string;
  script: string;
  verifiedLeadCriteria: string;
  defaultLanguage: 'gu-IN' | 'hi-IN';
  gujaratiVoice: string;
  hindiVoice: string;
  pace: number;
  model: string;
  maxCallSeconds: number;
  concurrency: number;
  maxAttempts: number;
  retryAfterMinutes: number;
  callingStart: string;
  callingEnd: string;
  callingTimezone: string;
  whatsappFollowup: boolean;
  whatsappMessage: string | null;
  whatsappSessionId: string | null;
  /** The paired phone whose SIM places the calls; null for the phone company. */
  simPhoneId?: string | null;
  simSlot?: number | null;
  /** Calls ringing on that phone the agent answers: never, all, ones nobody picked up in time, or non-contacts. */
  incomingMode?: 'off' | 'all' | 'missed' | 'unknown';
  incomingAfterSeconds?: number;
  /** 'always', or only within the calling hours. */
  incomingHours?: 'always' | 'agent';
  incomingGreeting?: string | null;
  /** Set when a recorded voice is played instead of the AI talking. */
  recordingName?: string | null;
  recordingSeconds?: number | null;
  isDefault: boolean;
}

/** What "Write with AI" gives back for an agent (plan 031). */
export interface ScriptDraft {
  script: string;
  greeting: string;
  verifiedLeadCriteria: string;
}

export const CALL_LIST_STATUSES = [
  'new',
  'calling',
  'no_answer',
  'interested',
  'callback',
  'not_interested',
  'wrong_number',
  'do_not_call',
] as const;
export type CallListStatus = (typeof CALL_LIST_STATUSES)[number];

/** A saved call list (plan 029), with how many people are in each status. */
export interface CallListSummary {
  id: string;
  name: string;
  source: 'dashboard' | 'phone';
  createdAt: string;
  total: number;
  counts: Partial<Record<CallListStatus, number>>;
}

/** One person on a call list, with what came of the calls to them. */
export interface CallListPerson {
  id: string;
  phone: string;
  name: string | null;
  company: string | null;
  about: string | null;
  status: CallListStatus;
  score: number | null;
  temperature: string | null;
  lastSummary: string | null;
  nextStep: string | null;
  notes: string | null;
  calls: number;
  lastCallAt: string | null;
}

export interface AiCallBatch {
  id: string;
  agentId: string;
  name: string;
  source: 'upload' | 'leads';
  status: 'running' | 'paused' | 'completed' | 'canceled';
  totalContacts: number;
  sendWhatsapp: boolean;
  createdAt: string;
  counts: Partial<Record<AiCallStatus, number>>;
  verified: number;
}

export interface AiCallingSetup {
  /** This server's own https address, offered when no public address is saved yet. */
  suggestedPublicUrl?: string | null;
  sarvamKey: boolean;
  groqKey: boolean;
  /** The phone company placing calls now, or null when none has all its keys. */
  telephonyProvider: AiTelephonyName | null;
  /** Why the active phone company cannot place calls, when it said so. */
  telephonyError: string | null;
  twilioConfigured: boolean;
  twilioAccountType: string | null;
  twilioNumberOwned: boolean | null;
  twilioVerifiedCallerIds: number | null;
  twilioError: string | null;
  publicUrl: string | null;
  publicUrlReachable: boolean | null;
  readyForPhoneCalls: boolean;
  /** Voices and model set for every agent by the global settings; the agent's own choice is not used. */
  agentOverrides: Partial<Record<'gujaratiVoice' | 'hindiVoice' | 'model', string>>;
  /** Port the API listens on, for the tunnel command. */
  serverPort: number;
}

export type AiCallOutcomeName =
  'interested' | 'callback' | 'not_interested' | 'wrong_number' | 'do_not_call' | 'no_conversation';

/** GET /ai-calling/dashboard: this business's phone calls for today, 7 or 30 days (days counted in Indian time). */
export interface AiCallDashboard {
  days: 1 | 7 | 30;
  from: string;
  totals: {
    calls: number;
    connected: number;
    verified: number;
    hot: number;
    talkSeconds: number;
    avgTalkSeconds: number;
    connectRate: number;
    verifyRate: number;
  };
  outcomes: Record<AiCallOutcomeName, number>;
  daily: Array<{ date: string; calls: number; connected: number; verified: number }>;
}

export interface CallContact {
  phone: string;
  name: string | null;
}

export type AiTtsProvider = 'sarvam' | 'elevenlabs' | 'chariot';

export type AiTelephonyName = 'twilio' | 'plivo' | 'exotel';

export interface AiProviderConfig {
  overrideAgentSettings: boolean;
  telephony?: 'auto' | AiTelephonyName;
  twilioMode?: 'auto' | 'stream' | 'gather';
  exotelApiHost?: 'api.in.exotel.com' | 'api.exotel.com';
  stt: 'sarvam' | 'deepgram' | 'chariot';
  ttsGujarati: AiTtsProvider;
  ttsHindi: AiTtsProvider;
  ttsEnglish: AiTtsProvider;
  sarvamGujaratiVoice?: string;
  sarvamHindiVoice?: string;
  elevenVoiceId: string;
  elevenModel: string;
  elevenOutputFormat: string;
  chariotVoiceId?: string;
  llm: 'groq' | 'openai-compatible';
  groqModel?: string;
  llmBaseUrl: string;
  llmModel: string;
}

export type AiSecretState = 'saved' | 'environment' | 'platform' | 'missing';

/** `?businessId=` for the super admin's per-business AI calling setup; '' for the platform setup. */
const forBusiness = (businessId?: string) => (businessId ? `?businessId=${encodeURIComponent(businessId)}` : '');

export type AiSecretName =
  | 'SARVAM_API_KEY'
  | 'DEEPGRAM_API_KEY'
  | 'ELEVENLABS_API_KEY'
  | 'CHARIOT_API_KEY'
  | 'LLM_API_KEY'
  | 'TWILIO_ACCOUNT_SID'
  | 'TWILIO_AUTH_TOKEN'
  | 'TWILIO_PHONE_NUMBER'
  | 'PLIVO_AUTH_ID'
  | 'PLIVO_AUTH_TOKEN'
  | 'PLIVO_PHONE_NUMBER'
  | 'EXOTEL_ACCOUNT_SID'
  | 'EXOTEL_API_KEY'
  | 'EXOTEL_API_TOKEN'
  | 'EXOTEL_CALLER_ID';

/** One part of a call and the engine that will really run it (see effectiveEngines on the server). */
export interface AiEngineRow {
  engine: string;
  detail: string;
  source: 'global' | 'agent' | 'line';
  status: 'ready' | 'fallback' | 'missing';
  note: string;
  fixKey?: AiSecretName;
}

export interface AiEffectiveEngines {
  overrideOn: boolean;
  telephony: AiEngineRow;
  stt: AiEngineRow;
  ttsGujarati: AiEngineRow;
  ttsHindi: AiEngineRow;
  ttsEnglish: AiEngineRow;
  llm: AiEngineRow;
}

export interface AiProvidersState {
  config: AiProviderConfig;
  /** 'platform': a business without its own key uses the platform's (only with a businessId). */
  secrets: Record<AiSecretName, AiSecretState>;
  /** What the next call really uses, from the saved settings. */
  effective: AiEffectiveEngines;
}

export interface SimPhoneDevice {
  id: string;
  name: string;
  model: string | null;
  sims: { slot: number; label: string }[];
  lastSeenAt: string | null;
  /** End of the 30 days paid for; in the past: the fee is due and the phone cannot call or send SMS. */
  paidUntil: string | null;
  online: boolean;
  canControlCalls: boolean;
  canSendSms: boolean;
  /** Its call sound helper runs, so Artha can talk on its calls. */
  canCarrySound: boolean;
}

export type SimCallOutcome = 'answered' | 'missed' | 'rejected' | 'no_answer' | 'busy' | 'failed';
export type SimAudioRoute = 'earpiece' | 'speaker' | 'bluetooth' | 'wired';

export interface SimCallRow {
  id: string;
  phoneId: string;
  direction: 'in' | 'out';
  number: string;
  contactName: string | null;
  status: 'requested' | 'dialing' | 'ringing' | 'active' | 'holding' | 'ended';
  outcome: SimCallOutcome | null;
  error: string | null;
  startedAt: string;
  answeredAt: string | null;
  durationSeconds: number;
  /** Placed by AI Calling, not by a person. */
  automatic: boolean;
  /** The history only: Artha's own conversation, when it talked on this call. */
  aiCallId?: string | null;
  /** What came of it and what was said: written by the AI for its own calls, or by a person. */
  reply?: AiCallOutcomeName | null;
  summary?: string | null;
  leadId?: string | null;
}

/** Today, or the last 7 or 30 days. */
export type SimCallDays = 1 | 7 | 30;

export type SimLiveCall = SimCallRow & { muted: boolean; route: SimAudioRoute | null; talkedSeconds: number };

export interface SimMessageRow {
  id: string;
  phoneId: string;
  number: string;
  contactName: string | null;
  body: string;
  status: 'requested' | 'sent' | 'delivered' | 'failed';
  error: string | null;
  createdAt: string;
}

const simQuery = (q: { search?: string; outcome?: string; only?: string; days?: number; limit?: number }) =>
  new URLSearchParams(Object.entries(q).flatMap(([k, v]) => (v ? [[k, String(v)]] : []))).toString();

export const simPhoneApi = {
  live: () => request<{ phones: SimPhoneDevice[]; calls: SimLiveCall[] }>('/sim-phone/live'),
  createPairCode: (server: string) =>
    request<{ code: string; expiresAt: string; qr: string; appUrl?: string; appQr?: string }>('/sim-phone/pair-codes', {
      method: 'POST',
      body: JSON.stringify({ server }),
    }),
  renamePhone: (id: string, name: string) =>
    request<unknown>(`/sim-phone/phones/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  removePhone: (id: string) => request<void>(`/sim-phone/phones/${id}`, { method: 'DELETE' }),
  dial: (body: { phoneId: string; number: string; simSlot?: number }) =>
    request<SimCallRow>('/sim-phone/calls', { method: 'POST', body: JSON.stringify(body) }),
  callAction: (id: string, action: string, value?: string) =>
    request<unknown>(`/sim-phone/calls/${id}/action`, { method: 'POST', body: JSON.stringify({ action, value }) }),
  calls: (q: { search?: string; outcome?: string; only?: string; days?: SimCallDays; limit?: number }) =>
    request<{ items: SimCallRow[]; total: number }>(`/sim-phone/calls?${simQuery(q)}`),
  saveReply: (id: string, body: { reply: AiCallOutcomeName; note: string }) =>
    request<void>(`/sim-phone/calls/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  report: (days?: SimCallDays) =>
    request<{ calls: number; answered: number; talkSeconds: number; positive: number; leads: number }>(
      `/sim-phone/report?${simQuery({ days })}`,
    ),
  sendSms: (body: { phoneId: string; number: string; body: string; simSlot?: number }) =>
    request<SimMessageRow>('/sim-phone/sms', { method: 'POST', body: JSON.stringify(body) }),
  messages: (q: { search?: string; limit?: number }) =>
    request<{ items: SimMessageRow[]; total: number }>(`/sim-phone/sms?${simQuery(q)}`),
};

export const aiCallingApi = {
  setup: (fresh = false) => request<AiCallingSetup>(`/ai-calling/setup${fresh ? '?fresh=true' : ''}`),
  providers: (businessId?: string) => request<AiProvidersState>(`/ai-calling/providers${forBusiness(businessId)}`),
  saveProviders: (config: Partial<AiProviderConfig>, businessId?: string) =>
    request<AiProvidersState>(`/ai-calling/providers${forBusiness(businessId)}`, {
      method: 'PUT',
      body: JSON.stringify(config),
    }),
  elevenLabsVoices: (businessId?: string) =>
    request<{
      configured: boolean;
      voices: Array<{ id: string; name: string; category?: string; description?: string }>;
      error?: string;
    }>(`/ai-calling/elevenlabs/voices${forBusiness(businessId)}`),
  saveSecret: (name: AiSecretName, value: string | null, businessId?: string) =>
    request<AiProvidersState>(`/ai-calling/providers/secrets/${name}${forBusiness(businessId)}`, {
      method: 'PUT',
      body: JSON.stringify({ value }),
    }),
  setPublicUrl: (url: string) =>
    request<{ publicUrl: string | null }>('/ai-calling/public-url', { method: 'PUT', body: JSON.stringify({ url }) }),
  stats: () => request<Partial<Record<AiCallStatus | 'verified', number>>>('/ai-calling/stats'),
  dashboard: (days: 1 | 7 | 30) => request<AiCallDashboard>(`/ai-calling/dashboard?days=${days}`),
  agents: () => request<VoiceAgent[]>('/ai-calling/agents'),
  updateAgent: (id: string, change: Partial<VoiceAgent>) =>
    request<VoiceAgent>(`/ai-calling/agents/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(change),
    }),
  /** Voices are base64 of 8 kHz mu-law, the sound of a phone call. */
  recording: (id: string) => request<{ audio: string }>(`/ai-calling/agents/${encodeURIComponent(id)}/recording`),
  setRecording: (id: string, voice: { name: string; audio: string }) =>
    request<VoiceAgent>(`/ai-calling/agents/${encodeURIComponent(id)}/recording`, {
      method: 'PUT',
      body: JSON.stringify(voice),
    }),
  deleteRecording: (id: string) =>
    request<VoiceAgent>(`/ai-calling/agents/${encodeURIComponent(id)}/recording`, { method: 'DELETE' }),
  calls: (
    filters: {
      status?: string;
      verified?: boolean;
      batchId?: string;
      search?: string;
      limit?: number;
      offset?: number;
    } = {},
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v !== undefined && v !== '') qs.set(k, String(v));
    const query = qs.toString();
    return request<{ items: AiCall[]; total: number }>(`/ai-calling/calls${query ? `?${query}` : ''}`);
  },
  call: (id: string) => request<AiCall>(`/ai-calling/calls/${encodeURIComponent(id)}`),
  queueCall: (input: { phone: string; name?: string; agentId?: string; leadId?: string }) =>
    request<AiCall>('/ai-calling/calls', { method: 'POST', body: JSON.stringify(input) }),
  deleteCall: (id: string) => request<void>(`/ai-calling/calls/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  deleteCallsOfNumber: (phone: string) =>
    request<{ deleted: number }>('/ai-calling/calls/delete-number', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    }),
  cancelCall: (id: string) => request<AiCall>(`/ai-calling/calls/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  sendWhatsapp: (id: string) =>
    request<AiCall>(`/ai-calling/calls/${encodeURIComponent(id)}/whatsapp`, { method: 'POST' }),
  previewUpload: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ contacts: CallContact[]; invalid: number; duplicates: number; notRead: number }>(
      '/ai-calling/uploads/preview',
      {
        method: 'POST',
        body: form,
      },
    );
  },
  createBatch: (input: {
    name: string;
    agentId?: string;
    contacts: CallContact[];
    sendWhatsapp?: boolean;
    /** The person confirmed that everyone on the list agreed to be called. */
    consentConfirmed: boolean;
    source?: 'upload' | 'leads';
  }) =>
    request<AiCallBatch & { queued: number; skipped: number }>('/ai-calling/batches', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  batches: () => request<AiCallBatch[]>('/ai-calling/batches'),
  draftScript: (input: {
    companyName: string;
    sells: string;
    audience?: string;
    goal?: string;
    language: 'gu-IN' | 'hi-IN';
    agentId?: string;
  }) => request<ScriptDraft>('/ai-calling/agents/draft-script', { method: 'POST', body: JSON.stringify(input) }),
  callLists: (page = 1) =>
    request<{ items: CallListSummary[]; total: number }>(`/ai-calling/lists?page=${page}&limit=20`),
  uploadCallList: (file: File, name: string) => {
    const form = new FormData();
    form.append('file', file);
    form.append('name', name);
    return request<{ list: CallListSummary; added: number; invalid: number; duplicates: number; notRead: number }>(
      '/ai-calling/lists',
      { method: 'POST', body: form },
    );
  },
  callListContacts: (id: string, q: { status?: string; q?: string; page?: number }) => {
    const params = new URLSearchParams({ page: String(q.page ?? 1), limit: '50' });
    if (q.status) params.set('status', q.status);
    if (q.q) params.set('q', q.q);
    return request<{ items: CallListPerson[]; total: number }>(
      `/ai-calling/lists/${encodeURIComponent(id)}/contacts?${params.toString()}`,
    );
  },
  updateListPerson: (id: string, personId: string, change: { status?: CallListStatus; notes?: string }) =>
    request<CallListPerson>(`/ai-calling/lists/${encodeURIComponent(id)}/contacts/${encodeURIComponent(personId)}`, {
      method: 'PATCH',
      body: JSON.stringify(change),
    }),
  callTheList: (id: string, input: { agentId?: string; only: 'new' | 'not_done'; consentConfirmed: boolean }) =>
    request<AiCallBatch & { queued: number; skipped: number }>(`/ai-calling/lists/${encodeURIComponent(id)}/call`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deleteCallList: (id: string) => request<void>(`/ai-calling/lists/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  batchAction: (id: string, action: 'pause' | 'resume' | 'cancel' | 'stop') =>
    request<AiCallBatch>(`/ai-calling/batches/${encodeURIComponent(id)}/action`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  startTestCall: (agentId?: string) =>
    request<{ callId: string; token: string; path: string }>('/ai-calling/test-call', {
      method: 'POST',
      body: JSON.stringify(agentId ? { agentId } : {}),
    }),
  testCalls: () => request<AiCall[]>('/ai-calling/test-calls'),
  logs: (
    filters: {
      level?: string;
      subsystem?: string;
      search?: string;
      callId?: string;
      limit?: number;
    } = {},
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v !== undefined && v !== '') qs.set(k, String(v));
    const query = qs.toString();
    return request<AiCallingLogsResponse>(`/ai-calling/logs${query ? `?${query}` : ''}`);
  },
  clearLogs: () => request<{ cleared: boolean }>('/ai-calling/logs/clear', { method: 'POST' }),
  diagnostics: (businessId?: string) =>
    request<AiCallingDiagnosticsResult>(`/ai-calling/diagnostics${forBusiness(businessId)}`),
};

export type AiLogSubsystem = 'stt' | 'tts' | 'llm' | 'media' | 'dialer' | 'call' | 'config';
export type AiLogLevel = 'info' | 'warn' | 'error' | 'debug';

export interface AiCallLogEvent {
  id: string;
  timestamp: string;
  level: AiLogLevel;
  subsystem: AiLogSubsystem;
  message: string;
  callId?: string | null;
  channel?: 'phone' | 'browser' | null;
  details?: Record<string, unknown> | null;
}

export interface FailedCallSummary {
  id: string;
  phone: string;
  contactName: string | null;
  channel: string;
  status: string;
  error: string | null;
  durationSeconds: number;
  turnsCount: number;
  createdAt: string;
  endedAt: string | null;
}

export interface AiCallingLogsResponse {
  events: AiCallLogEvent[];
  total: number;
  subsystemCounts: Record<string, number>;
  recentFailedCalls: FailedCallSummary[];
}

export interface AiCallingDiagnosticItem {
  key: string;
  name: string;
  subsystem: AiLogSubsystem;
  status: 'ok' | 'warning' | 'error' | 'skipped';
  message: string;
  latencyMs?: number;
  details?: Record<string, unknown>;
}

export interface AiCallingDiagnosticsResult {
  timestamp: string;
  allOk: boolean;
  items: AiCallingDiagnosticItem[];
}

/** ws:// or wss:// URL for an API websocket path, honouring VITE_API_URL like API_BASE_URL does. */
export function apiWebSocketUrl(path: string): string {
  const base = API_ORIGIN || window.location.origin;
  return `${base.replace(/^http/i, 'ws')}${path}`;
}

export interface TestWebhookResult {
  success: boolean;
  statusCode: number;
  statusText: string;
  durationMs: number;
  resolvedUrl: string;
  headers?: Record<string, string>;
  data?: unknown;
  error?: string;
}

export interface CapturedWebhookRequest {
  id: string;
  method: string;
  path: string;
  url: string;
  query: Record<string, unknown>;
  headers: Record<string, string>;
  body: unknown;
  ip: string;
  receivedAt: string;
}

export const webhookTestApi = {
  getRequests: () => request<{ total: number; requests: CapturedWebhookRequest[] }>('/webhook-test/requests'),
  getLatest: () => request<CapturedWebhookRequest>('/webhook-test/latest'),
  clearRequests: () => request<{ success: boolean; message: string }>('/webhook-test/requests', { method: 'DELETE' }),
};

/**
 * Full dynamic URL for the built-in webhook test receiver.
 * Resolves against API_ORIGIN (e.g. VITE_API_URL in split setups) or the current
 * browser origin (window.location.origin) so it works dynamically across ports,
 * reverse proxies, LAN IPs, and custom domains.
 */
export function getWebhookTestUrl(subpath = 'echo'): string {
  const origin = API_ORIGIN || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:2785');
  const cleanSubpath = subpath ? subpath.replace(/^\/+/, '') : 'echo';
  return `${origin}/api/webhook-test/${cleanSubpath}`;
}

// =============================================================================
// Campaigns & Consent
// =============================================================================

export interface Campaign {
  id: string;
  businessId: string;
  name: string;
  description: string | null;
  sessionId: string;
  templateId: string | null;
  messageContent: string | null;
  /** `metaTemplate` here makes a Cloud API campaign send an approved Meta template. */
  messageOptions?: {
    metaTemplate?: {
      name: string;
      language: string;
      bodyParams: string[];
      paramNames?: string[];
      headerParam?: string;
      headerParamName?: string;
      nameFallback?: string;
      headerMedia?: { type: 'image' | 'video' | 'document'; id: string; filename?: string };
      headerLocation?: { latitude: number; longitude: number; name?: string; address?: string };
      couponCode?: string;
      couponIndex?: number;
      category?: string;
    };
  } | null;
  status: string;
  scheduledAt: string | null;
  totalRecipients: number;
  sentCount: number;
  deliveredCount: number;
  failedCount: number;
  ratePerMinute: number;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledMessage {
  id: string;
  businessId: string;
  sessionId: string;
  chatId: string;
  content: string;
  scheduledAt: string;
  status: string;
  sentAt: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface ConsentRecord {
  id: string;
  businessId: string;
  waContactId: string;
  channel: string;
  status: string;
  consentedAt: string | null;
  revokedAt: string | null;
  source: string | null;
  createdAt: string;
  updatedAt: string;
}

export const campaignApi = {
  list: (params?: { status?: string; limit?: number; offset?: number }) => {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.offset) query.set('offset', String(params.offset));
    const qs = query.toString();
    return request<Campaign[]>(`/campaigns${qs ? `?${qs}` : ''}`);
  },
  get: (id: string) => request<Campaign>(`/campaigns/${id}`),
  create: (data: Partial<Campaign>) => request<Campaign>('/campaigns', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: Partial<Campaign>) =>
    request<Campaign>(`/campaigns/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  schedule: (id: string, scheduledAt: string) =>
    request<Campaign>(`/campaigns/${id}/schedule`, { method: 'POST', body: JSON.stringify({ scheduledAt }) }),
  pause: (id: string) => request<Campaign>(`/campaigns/${id}/pause`, { method: 'POST' }),
  start: (id: string) => request<Campaign>(`/campaigns/${id}/start`, { method: 'POST' }),
  /** `withoutNumber`: contacts of the segment that were left out because they have no phone number. */
  addRecipients: (id: string, data: { chatIds: string[]; names?: string[]; segmentId?: string }) =>
    request<{ added: number; withoutNumber?: number }>(`/campaigns/${id}/recipients`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getRecipients: (id: string, params?: { limit?: number; offset?: number }) => {
    const query = new URLSearchParams();
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.offset) query.set('offset', String(params.offset));
    const qs = query.toString();
    return request<Array<{ id: string; chatId: string; status: string; sentAt?: string; errorMessage?: string }>>(
      `/campaigns/${id}/recipients${qs ? `?${qs}` : ''}`,
    );
  },
  /** Everyone in the campaign (up to 10,000), so the counts shown are the real ones. */
  allRecipients: async (id: string) => {
    const all: Awaited<ReturnType<typeof campaignApi.getRecipients>> = [];
    for (;;) {
      const page = await campaignApi.getRecipients(id, { limit: 1000, offset: all.length });
      all.push(...page);
      if (page.length < 1000) return all;
    }
  },
  cancel: (id: string) => request<Campaign>(`/campaigns/${id}/cancel`, { method: 'POST' }),
  delete: (id: string) => request<void>(`/campaigns/${id}`, { method: 'DELETE' }),
};

export const scheduledMessageApi = {
  list: (params?: { status?: string; limit?: number; offset?: number }) => {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.offset) query.set('offset', String(params.offset));
    const qs = query.toString();
    return request<ScheduledMessage[]>(`/scheduled-messages${qs ? `?${qs}` : ''}`);
  },
  create: (data: { sessionId: string; chatId: string; content: string; scheduledAt: string }) =>
    request<ScheduledMessage>('/scheduled-messages', { method: 'POST', body: JSON.stringify(data) }),
  cancel: (id: string) => request<ScheduledMessage>(`/scheduled-messages/${id}/cancel`, { method: 'POST' }),
};

export const consentApi = {
  list: (params?: { status?: string; limit?: number; offset?: number }) => {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.offset) query.set('offset', String(params.offset));
    const qs = query.toString();
    return request<ConsentRecord[]>(`/consent${qs ? `?${qs}` : ''}`);
  },
  get: (waContactId: string) => request<ConsentRecord>(`/consent/${encodeURIComponent(waContactId)}`),
  update: (waContactId: string, data: { status: string; source?: string }) =>
    request<ConsentRecord>(`/consent/${encodeURIComponent(waContactId)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
};

// =============================================================================
// AI
// =============================================================================

export interface AiConfig {
  id: string;
  businessId: string;
  enabled: boolean;
  provider: string;
  model: string | null;
  apiEndpoint: string | null;
  systemPrompt: string | null;
  maxTokens: number;
  maxContextMessages: number;
  useKnowledgeBase: boolean;
  autoHandoff: boolean;
  handoffKeywords: string | null;
  fallbackMessage: string | null;
  updatedAt: string;
}

export interface AiModel {
  id: string;
  name: string;
  provider: string;
}

export interface AiChatResponse {
  reply: string;
  handoff: boolean;
  confidence: string;
  sourceDocs?: string[];
  tokensUsed?: number;
}

export const aiApi = {
  getConfig: () => request<AiConfig>('/ai/config'),
  getModels: () => request<AiModel[]>('/ai/models'),
  chat: (data: {
    message: string;
    sessionId?: string;
    conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
  }) => request<AiChatResponse>('/ai/chat', { method: 'POST', body: JSON.stringify(data) }),
  /** All documents without their full text; `search` also looks in the full texts. */
  listDocs: (search = '') =>
    request<unknown[]>(`/ai/knowledge?summary=true&limit=100&search=${encodeURIComponent(search)}`),
  getDoc: (id: string) => request<unknown>(`/ai/knowledge/${id}`),
  createDoc: (data: Record<string, unknown>) =>
    request<unknown>('/ai/knowledge', {
      method: 'POST',
      body: JSON.stringify({
        title: data.title,
        content: data.content,
        fileType: data.fileType || data.type || 'faq',
        type: data.type || data.fileType || 'faq',
      }),
    }),
  updateDoc: (id: string, data: Record<string, unknown>) =>
    request<unknown>(`/ai/knowledge/${id}`, {
      method: 'PUT',
      body: JSON.stringify({
        title: data.title,
        content: data.content,
        fileType: data.fileType || data.type,
        type: data.type || data.fileType,
      }),
    }),
  deleteDoc: (id: string) => request<void>(`/ai/knowledge/${id}`, { method: 'DELETE' }),
  updateConfig: (data: Record<string, unknown>) => {
    const payload: Record<string, unknown> = {};
    if (data.enabled !== undefined) payload.enabled = Boolean(data.enabled);
    if (data.provider !== undefined) payload.provider = data.provider;
    if (data.model !== undefined) payload.model = data.model;
    if (data.apiEndpoint !== undefined) payload.apiEndpoint = data.apiEndpoint;
    if (data.systemPrompt !== undefined) payload.systemPrompt = data.systemPrompt;
    if (data.temperature !== undefined) payload.temperature = Number(data.temperature);
    if (data.maxTokens !== undefined) payload.maxTokens = Number(data.maxTokens);
    if (data.maxContextMessages !== undefined) payload.maxContextMessages = Number(data.maxContextMessages);
    if (data.useKnowledgeBase !== undefined) payload.useKnowledgeBase = Boolean(data.useKnowledgeBase);
    if (data.autoHandoff !== undefined) payload.autoHandoff = Boolean(data.autoHandoff);
    if (data.handoffKeywords !== undefined) payload.handoffKeywords = data.handoffKeywords;
    if (data.fallbackMessage !== undefined) payload.fallbackMessage = data.fallbackMessage;
    if (data.sessionScopes !== undefined) payload.sessionScopes = data.sessionScopes;
    return request<AiConfig>('/ai/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
};

export interface Business {
  id: string;
  name: string;
  slug: string;
  plan: string;
  isActive: boolean;
  settings?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface BusinessMembership {
  id: string;
  businessId: string;
  apiKeyId: string;
  businessRole: 'owner' | 'admin' | 'agent' | 'viewer';
  createdAt: string;
  updatedAt: string;
}

export const businessApi = {
  list: () => request<Business[]>('/businesses'),
  get: (id: string) => request<Business>(`/businesses/${id}`),
  create: (data: { name: string; slug?: string; plan?: string; settings?: Record<string, unknown> }) =>
    request<Business>('/businesses', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: Partial<Business>) =>
    request<Business>(`/businesses/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  delete: (id: string, confirmName: string) =>
    request<void>(`/businesses/${id}`, { method: 'DELETE', body: JSON.stringify({ confirmName }) }),
  getMemberships: (businessId: string) => request<BusinessMembership[]>(`/businesses/${businessId}/memberships`),
  addMembership: (businessId: string, data: { apiKeyId: string; businessRole?: BusinessMembership['businessRole'] }) =>
    request<BusinessMembership>(`/businesses/${businessId}/memberships`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  removeMembership: (businessId: string, membershipId: string) =>
    request<void>(`/businesses/${businessId}/memberships/${membershipId}`, { method: 'DELETE' }),
};

// =============================================================================
// Canned Responses
// =============================================================================

export interface CannedResponse {
  id: string;
  businessId: string;
  title: string;
  shortcut: string;
  content: string;
  category: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export const cannedResponseApi = {
  list: (opts?: { category?: string; search?: string; limit?: number; offset?: number }) => {
    const params = new URLSearchParams();
    if (opts?.category) params.set('category', opts.category);
    if (opts?.search) params.set('search', opts.search);
    if (opts?.limit) params.set('limit', String(opts.limit));
    if (opts?.offset) params.set('offset', String(opts.offset));
    const qs = params.toString();
    return request<CannedResponse[]>(`/canned-responses${qs ? `?${qs}` : ''}`);
  },
  get: (id: string) => request<CannedResponse>(`/canned-responses/${id}`),
  create: (data: { title: string; shortcut: string; content: string; category?: string }) =>
    request<CannedResponse>('/canned-responses', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: Partial<{ title: string; shortcut: string; content: string; category: string }>) =>
    request<CannedResponse>(`/canned-responses/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  delete: (id: string) => request<void>(`/canned-responses/${id}`, { method: 'DELETE' }),
};

// =============================================================================
// Assignment Rules
// =============================================================================

export interface AssignmentRule {
  id: string;
  businessId: string;
  name: string;
  strategy: 'round_robin' | 'least_active' | 'manual';
  agents: string[] | null;
  conditions: Record<string, unknown> | null;
  enabled: boolean;
  priority: number;
  lastAssignedIndex: number;
  createdAt: string;
  updatedAt: string;
}

export const assignmentRuleApi = {
  list: () => request<AssignmentRule[]>('/assignment-rules'),
  get: (id: string) => request<AssignmentRule>(`/assignment-rules/${id}`),
  create: (data: { name: string; strategy?: string; agents?: string[]; enabled?: boolean; priority?: number }) =>
    request<AssignmentRule>('/assignment-rules', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: Partial<AssignmentRule>) =>
    request<AssignmentRule>(`/assignment-rules/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  delete: (id: string) => request<void>(`/assignment-rules/${id}`, { method: 'DELETE' }),
};

// =============================================================================
// Notifications
// =============================================================================

export interface Notification {
  id: string;
  businessId: string;
  recipientId: string | null;
  type: string;
  title: string;
  message: string | null;
  data: Record<string, unknown> | null;
  read: boolean;
  readAt: string | null;
  createdAt: string;
}

export const notificationApi = {
  list: (opts?: { unreadOnly?: boolean; limit?: number; offset?: number }) => {
    const params = new URLSearchParams();
    if (opts?.unreadOnly) params.set('unreadOnly', 'true');
    if (opts?.limit) params.set('limit', String(opts.limit));
    if (opts?.offset) params.set('offset', String(opts.offset));
    const qs = params.toString();
    return request<Notification[]>(`/notifications${qs ? `?${qs}` : ''}`);
  },
  getUnreadCount: () => request<{ count: number }>('/notifications/unread-count'),
  markAsRead: (id: string) => request<Notification>(`/notifications/${id}/read`, { method: 'POST' }),
  markAllRead: () => request<{ success: boolean }>('/notifications/read-all', { method: 'POST' }),
  delete: (id: string) => request<void>(`/notifications/${id}`, { method: 'DELETE' }),
  deleteAll: () => request<void>('/notifications', { method: 'DELETE' }),
};

// =============================================================================
// Contact Segments
// =============================================================================

export interface ContactSegment {
  id: string;
  businessId: string;
  name: string;
  description: string | null;
  filters: Record<string, unknown> | null;
  staticContactIds: string[] | null;
  type: 'dynamic' | 'static';
  contactCount: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export const contactSegmentApi = {
  list: (opts?: { limit?: number; offset?: number }) => {
    const params = new URLSearchParams();
    if (opts?.limit) params.set('limit', String(opts.limit));
    if (opts?.offset) params.set('offset', String(opts.offset));
    const qs = params.toString();
    return request<ContactSegment[]>(`/contact-segments${qs ? `?${qs}` : ''}`);
  },
  get: (id: string) => request<ContactSegment>(`/contact-segments/${id}`),
  getContacts: (id: string, opts?: { limit?: number; offset?: number }) => {
    const params = new URLSearchParams();
    if (opts?.limit) params.set('limit', String(opts.limit));
    if (opts?.offset) params.set('offset', String(opts.offset));
    const qs = params.toString();
    return request<CrmContact[]>(`/contact-segments/${id}/contacts${qs ? `?${qs}` : ''}`);
  },
  create: (data: {
    name: string;
    description?: string;
    filters?: Record<string, unknown>;
    staticContactIds?: string[];
    type?: string;
  }) => request<ContactSegment>('/contact-segments', { method: 'POST', body: JSON.stringify(data) }),
  update: (
    id: string,
    data: Partial<{
      name: string;
      description: string;
      filters: Record<string, unknown> | null;
      staticContactIds: string[];
    }>,
  ) => request<ContactSegment>(`/contact-segments/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  delete: (id: string) => request<void>(`/contact-segments/${id}`, { method: 'DELETE' }),
};

// =============================================================================
// Contact Import/Export
// =============================================================================

export const contactImportExportApi = {
  importCsv: (csv: string) =>
    request<{ imported: number; skipped: number; errors: string[] }>('/contacts/import', {
      method: 'POST',
      body: JSON.stringify({ csv }),
    }),
  exportCsv: () => requestText('/contacts/export/csv'),
  exportConversationsCsv: () => requestText('/export/conversations'),
};

// =============================================================================
// Settings (runtime)
// =============================================================================

export const settingsApi = {
  get: () => request<Record<string, unknown>>('/settings'),
  update: (data: { notifications?: Record<string, unknown> }) =>
    request<Record<string, unknown>>('/settings', { method: 'PUT', body: JSON.stringify(data) }),
};

// =============================================================================
// SLA Policies & Events
// =============================================================================

export const slaPolicyApi = {
  list: () => request<unknown[]>('/sla/policies'),
  get: (id: string) => request<unknown>(`/sla/policies/${id}`),
  create: (data: Record<string, unknown>) =>
    request<unknown>('/sla/policies', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: Record<string, unknown>) =>
    request<unknown>(`/sla/policies/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  delete: (id: string) => request<void>(`/sla/policies/${id}`, { method: 'DELETE' }),
};

export const slaEventApi = {
  list: (params?: Record<string, string>) => {
    const qs = params ? '?' + new URLSearchParams(params).toString() : '';
    return request<unknown[]>(`/sla/events${qs}`);
  },
  stats: () => request<{ total: number; breaches: number; met: number; complianceRate: number }>('/sla/stats'),
};

// =============================================================================
// A/B Testing
// =============================================================================

export const abTestApi = {
  list: () => request<unknown[]>('/ab-tests'),
  get: (id: string) => request<unknown>(`/ab-tests/${id}`),
  create: (data: Record<string, unknown>) =>
    request<unknown>('/ab-tests', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: Record<string, unknown>) =>
    request<unknown>(`/ab-tests/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  start: (id: string) => request<unknown>(`/ab-tests/${id}/start`, { method: 'POST' }),
  complete: (id: string) => request<unknown>(`/ab-tests/${id}/complete`, { method: 'POST' }),
  delete: (id: string) => request<void>(`/ab-tests/${id}`, { method: 'DELETE' }),
};

// =============================================================================
// Integrations
// =============================================================================

// =============================================================================
// Advisor Alerts
// =============================================================================

// =============================================================================
// Campaign Analytics
// =============================================================================

export interface MessageCostSummary {
  days: number;
  totals: { messages: number; inr: number; free: number; paid: number };
  byCategory: Array<{ category: string; messages: number; paid: number; free: number; inr: number }>;
  byDay: Array<{ date: string; messages: number; inr: number }>;
  campaigns: Array<{
    id: string;
    name: string;
    messages: number;
    delivered: number;
    failed: number;
    inr: number;
    replies: number;
    costPerReply: number | null;
  }>;
  budget: { monthlyBudgetInr: number | null; monthSpendInr: number };
  /** 'wallet': what the business's wallet was charged; 'estimate': Meta's price per message. */
  pricing?: 'wallet' | 'estimate';
}

export interface CostSuggestion {
  id: 'marketing_share' | 'paid_in_window' | 'failed_numbers' | 'too_frequent' | 'no_replies';
  title: string;
  detail: string;
  savingInr: number;
  numbers?: string[];
  /** The number in the title, so the dashboard can write the title in the chosen language. */
  count?: number;
}

export interface MetaBill {
  available: boolean;
  reason?: string;
  rows?: Array<{ category: string; type: string; volume: number; cost: number }>;
  totalCost?: number;
  totalVolume?: number;
}

/** What WhatsApp reported for one sent message (GET /message-costs/delivery). */
export interface DeliveryReport {
  status: 'unknown' | 'sent' | 'delivered' | 'read' | 'failed';
  category?: string | null;
  billable?: boolean | null;
  estimatedInr?: number;
  /** False while Meta has not sent any status webhook for it yet. */
  webhookSeen?: boolean;
  errorCode?: number | null;
  errorTitle?: string | null;
  why?: string;
  fix?: string;
}

/** WhatsApp message costs: Meta's price per message (from status webhooks), the real Meta bill, advice. */
export interface WhatsAppLogEvent {
  id: string;
  sessionId: string | null;
  kind: string;
  level: 'info' | 'success' | 'warning' | 'error';
  waMessageId: string | null;
  phone: string | null;
  summary: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface HealthCheck {
  id: string;
  ok: boolean | null;
  title: string;
  detail: string;
  fix?: string;
  action?: 'subscribe_app' | 'enable_ai' | 'register_number';
}

/** Message logs of official numbers: every send and webhook, and the delivery health check. */
export interface WhatsAppLogStats {
  total: number;
  delivered: number;
  read: number;
  failed: number;
  deliveryRate: number | null;
}

export const whatsappLogsApi = {
  list: (params: {
    sessionId?: string;
    level?: string;
    kind?: string;
    search?: string;
    sinceMinutes?: number;
    /** Only events from this moment on (ISO). */
    after?: string;
    limit?: number;
  }) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
    return request<WhatsAppLogEvent[]>(`/whatsapp-logs?${q.toString()}`);
  },
  /** Counted by the server over every message in the period, not only the ones listed. */
  stats: (sessionId: string | undefined, sinceMinutes: number) =>
    request<WhatsAppLogStats>(
      `/whatsapp-logs/stats?sinceMinutes=${sinceMinutes}${sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ''}`,
    ),
  health: (sessionId: string) =>
    request<HealthCheck[]>(`/whatsapp-logs/health?sessionId=${encodeURIComponent(sessionId)}`),
  subscribe: (sessionId: string) =>
    request<{ ok: boolean; message: string }>('/whatsapp-logs/health/subscribe', {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    }),
  /** Registers the number with Meta (error 133010). `pin`: the number's 6-digit two-step PIN. */
  registerNumber: (sessionId: string, pin: string) =>
    request<{ ok: boolean; message: string }>('/whatsapp-logs/health/register', {
      method: 'POST',
      body: JSON.stringify({ sessionId, pin }),
    }),
  enableAi: (sessionId: string) =>
    request<{ ok: boolean; message: string }>('/whatsapp-logs/health/enable-ai', {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    }),
};

export type WalletRates = Record<'marketing' | 'utility' | 'authentication' | 'service', number>;

export interface WalletOverview {
  enabled: boolean;
  balancePaise: number;
  blockWhenEmpty: boolean;
  lowBalanceAlertPaise: number;
  ratesPaise: WalletRates;
  /** From the fromMessages-th paid message of the month (UTC), messages cost discountPercent less. */
  volumeTiers: VolumeTier[];
  monthPaidMessages: number;
  /** Fee per paired SIM phone per 30 days; 0 is free. */
  simPhoneMonthPaise: number;
  razorpay: { configured: boolean; keyId: string | null };
  limits: { minRechargeInr: number; maxRechargeInr: number };
  isPlatformAdmin: boolean;
}

export interface VolumeTier {
  fromMessages: number;
  discountPercent: number;
}

export interface WalletTx {
  id: string;
  type: 'recharge' | 'charge' | 'adjustment';
  status: 'pending' | 'success' | 'failed';
  amountPaise: number;
  balanceAfterPaise: number | null;
  description: string;
  reference: string;
  razorpayPaymentId: string | null;
  createdAt: string;
}

export interface AdminWalletRow {
  businessId: string;
  name: string;
  active: boolean;
  enabled: boolean;
  balancePaise: number;
  blockWhenEmpty: boolean;
  ratesPaise: WalletRates | null;
}

/** Customer wallet: prepaid balance for WhatsApp messages, recharged through Razorpay. */
export const walletApi = {
  overview: () => request<WalletOverview>('/wallet'),
  transactions: (params: { limit?: number; offset?: number; type?: string } = {}) => {
    const q = new URLSearchParams();
    if (params.limit) q.set('limit', String(params.limit));
    if (params.offset) q.set('offset', String(params.offset));
    if (params.type) q.set('type', params.type);
    return request<{ items: WalletTx[]; total: number }>(`/wallet/transactions?${q.toString()}`);
  },
  createOrder: (amountInr: number) =>
    request<{ orderId: string; amountPaise: number; currency: string; keyId: string }>('/wallet/recharge/order', {
      method: 'POST',
      body: JSON.stringify({ amountInr }),
    }),
  verify: (input: { orderId: string; paymentId: string; signature: string }) =>
    request<{ credited: boolean; balancePaise: number | null }>('/wallet/recharge/verify', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  setAlert: (lowBalanceAlertInr: number) =>
    request<unknown>('/wallet/alert', { method: 'PUT', body: JSON.stringify({ lowBalanceAlertInr }) }),
  adminWallets: () => request<AdminWalletRow[]>('/wallet/admin/wallets'),
  adminUpdate: (
    businessId: string,
    patch: { enabled?: boolean; blockWhenEmpty?: boolean; ratesPaise?: WalletRates | null },
  ) =>
    request<unknown>(`/wallet/admin/wallets/${encodeURIComponent(businessId)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  adminAdjust: (businessId: string, amountInr: number, note: string) =>
    request<{ balancePaise: number }>(`/wallet/admin/wallets/${encodeURIComponent(businessId)}/adjust`, {
      method: 'POST',
      body: JSON.stringify({ amountInr, note }),
    }),
  adminSetSimPhoneFee: (monthPaise: number) =>
    request<{ monthPaise: number }>('/wallet/admin/sim-phone-fee', {
      method: 'PUT',
      body: JSON.stringify({ monthPaise }),
    }),
  adminSetRates: (rates: WalletRates) =>
    request<WalletRates>('/wallet/admin/rates', { method: 'PUT', body: JSON.stringify(rates) }),
  adminSetVolumeTiers: (tiers: VolumeTier[]) =>
    request<VolumeTier[]>('/wallet/admin/volume-tiers', { method: 'PUT', body: JSON.stringify({ tiers }) }),
};

export interface ShopifyStoreInfo {
  shopDomain: string;
  clientId: string;
  shopName: string;
  currency: string;
  status: 'connected' | 'error';
  lastError: string | null;
  productsSynced: number;
  lastSyncAt: string | null;
  webhooks: Record<string, string> | null;
  recoveryEnabled: boolean;
  recoveryDelayMinutes: number;
  discountCode: string;
  messageTemplate: string;
  sessionId: string | null;
  defaultCountryCode: string;
}

export interface ShopifyCheckoutRow {
  id: string;
  token: string;
  phone: string | null;
  firstName: string | null;
  totalPrice: number;
  currency: string;
  status: 'waiting' | 'sent' | 'recovered' | 'purchased' | 'skipped' | 'failed';
  sendAt: string | null;
  sentAt: string | null;
  orderTotal: number;
  error: string | null;
  updatedAt: string;
}

export type ShopifyOverview =
  | { connected: false; webhookUrl: string | null; defaultTemplate: string }
  | {
      connected: true;
      webhookUrl: string | null;
      defaultTemplate: string;
      store: ShopifyStoreInfo;
      stats: {
        abandoned: number;
        waiting: number;
        sent: number;
        recovered: number;
        recoveredRevenue: number;
        failed: number;
      };
      recent: ShopifyCheckoutRow[];
    };

export interface ShopifyRecoveryInput {
  enabled?: boolean;
  delayMinutes?: number;
  discountCode?: string;
  messageTemplate?: string;
  sessionId?: string;
  defaultCountryCode?: string;
}

export const shopifyApi = {
  overview: () => request<ShopifyOverview>('/commerce/shopify'),
  connect: (input: { shopDomain: string; clientId: string; clientSecret?: string; accessToken?: string }) =>
    request<ShopifyOverview>('/commerce/shopify/connect', { method: 'POST', body: JSON.stringify(input) }),
  disconnect: () => request<{ success: boolean }>('/commerce/shopify', { method: 'DELETE' }),
  sync: () =>
    request<{ synced: number; archived: number; complete: boolean }>('/commerce/shopify/sync', { method: 'POST' }),
  saveRecovery: (input: ShopifyRecoveryInput) =>
    request<ShopifyOverview>('/commerce/shopify/recovery', { method: 'PUT', body: JSON.stringify(input) }),
  sendTest: (phone: string) =>
    request<{ sent: boolean; text: string }>('/commerce/shopify/recovery/test', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    }),
};

export const messageCostsApi = {
  summary: (days: number) => request<MessageCostSummary>(`/message-costs/summary?days=${days}`),
  suggestions: (days: number) => request<CostSuggestion[]>(`/message-costs/suggestions?days=${days}`),
  metaBill: (sessionId: string, days: number) =>
    request<MetaBill>(`/message-costs/meta-bill?sessionId=${encodeURIComponent(sessionId)}&days=${days}`),
  precheck: (chatIds: string[]) =>
    request<{ inWindow: number; failedBefore: number }>('/message-costs/precheck', {
      method: 'POST',
      body: JSON.stringify({ chatIds }),
    }),
  delivery: (sessionId: string, messageId: string) =>
    request<DeliveryReport>(
      `/message-costs/delivery?sessionId=${encodeURIComponent(sessionId)}&messageId=${encodeURIComponent(messageId)}`,
    ),
  settings: () => request<{ monthlyBudgetInr: number | null }>('/message-costs/settings'),
  saveSettings: (monthlyBudgetInr: number | null) =>
    request<{ monthlyBudgetInr: number | null }>('/message-costs/settings', {
      method: 'PUT',
      body: JSON.stringify({ monthlyBudgetInr }),
    }),
};

export const campaignAnalyticsApi = {
  summary: () =>
    request<{
      totalCampaigns: number;
      completed: number;
      active: number;
      failed: number;
      totalSent: number;
      totalDelivered: number;
      totalFailed: number;
      deliveryRate: number;
    }>('/campaigns/analytics/summary'),
};

// =============================================================================
// Workflow Analytics
// =============================================================================

export const workflowAnalyticsApi = {
  summary: () =>
    request<{
      totalWorkflows: number;
      published: number;
      draft: number;
      totalRuns: number;
      completedRuns: number;
      failedRuns: number;
      successRate: number;
    }>('/workflows/analytics/summary'),
};

// =============================================================================
// Chatbot Training (knowledge docs via AI endpoints)
// =============================================================================

/** `sent`: WhatsApp took the message; it may still not reach the phone. */
export interface AdvisorAlertResult {
  sessionId: string;
  advisorChatId: string;
  advisorName?: string;
  sent: boolean;
  reason?: string;
}

export const advisorAlertApi = {
  list: () => request<Array<{ sessionId: string; advisorChatId: string; advisorName?: string }>>('/advisor-alerts'),
  register: (data: { sessionId: string; advisorChatId: string; advisorName?: string }) =>
    request<{ success: boolean }>('/advisor-alerts', { method: 'POST', body: JSON.stringify(data) }),
  unregister: (advisorChatId: string) =>
    request<void>(`/advisor-alerts?advisorChatId=${advisorChatId}`, { method: 'DELETE' }),
  test: () =>
    request<{ success: boolean; advisorCount: number; results: AdvisorAlertResult[] }>('/advisor-alerts/test', {
      method: 'POST',
    }),
};

// =============================================================================
// Feedback
// =============================================================================

export const feedbackApi = {
  list: (params?: Record<string, string>) => {
    const qs = params ? '?' + new URLSearchParams(params).toString() : '';
    return request<unknown[]>(`/feedback${qs}`);
  },
  stats: () =>
    request<{
      total: number;
      averageRating: number;
      distribution: Record<number, number>;
      agentStats?: Record<string, { total: number; avg: number }>;
    }>('/feedback/stats'),
  get: (id: string) => request<unknown>(`/feedback/${id}`),
  create: (data: Record<string, unknown>) =>
    request<unknown>('/feedback', { method: 'POST', body: JSON.stringify(data) }),
  requestViaWhatsApp: (data: { conversationId: string; sessionId: string; chatId: string }) =>
    request<{ success: boolean; reason?: string }>('/feedback/request-via-whatsapp', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  delete: (id: string) => request<void>(`/feedback/${id}`, { method: 'DELETE' }),
};

// =============================================================================
// Sync
// =============================================================================

export const syncApi = {
  providers: () =>
    request<Array<{ provider: string; label: string; dataTypes: string[]; description: string }>>('/sync/providers'),
  list: (provider?: string) => {
    const qs = provider ? `?provider=${provider}` : '';
    return request<unknown[]>(`/sync${qs}`);
  },
  get: (id: string) => request<unknown>(`/sync/${id}`),
  create: (data: Record<string, unknown>) => request<unknown>('/sync', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: Record<string, unknown>) =>
    request<unknown>(`/sync/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  trigger: (id: string) =>
    request<{ success: boolean; recordsSynced: number; destination: string }>(`/sync/${id}/trigger`, {
      method: 'POST',
    }),
  exportData: (id: string, format: 'json' | 'csv' = 'json', limit?: number) =>
    request<{ data: unknown; total?: number; mimeType: string; filename: string }>(
      `/sync/${id}/export?format=${format}${limit ? `&limit=${limit}` : ''}`,
    ),
  delete: (id: string) => request<void>(`/sync/${id}`, { method: 'DELETE' }),
};

// =============================================================================
// Follow-up & Dropped-user Recovery
// =============================================================================

export const followupApi = {
  rules: () => request<unknown[]>('/followup/rules'),
  getRule: (id: string) => request<unknown>(`/followup/rules/${id}`),
  createRule: (data: Record<string, unknown>) =>
    request<unknown>('/followup/rules', { method: 'POST', body: JSON.stringify(data) }),
  updateRule: (id: string, data: Record<string, unknown>) =>
    request<unknown>(`/followup/rules/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteRule: (id: string) => request<void>(`/followup/rules/${id}`, { method: 'DELETE' }),
  droppedUsers: (idleMinutes?: number) => {
    const qs = idleMinutes ? `?idleMinutes=${idleMinutes}` : '';
    return request<unknown[]>(`/followup/dropped-users${qs}`);
  },
  send: (data: { conversationId: string; sessionId: string; chatId: string; message: string }) =>
    request<{ success: boolean; reason?: string }>('/followup/send', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  stats: () =>
    request<{
      totalRules: number;
      activeRules: number;
      totalSent: number;
      totalRecovered: number;
      recoveryRate: number;
    }>('/followup/stats'),
};

export const googleApi = {
  status: () => request<{ configured: boolean; missing: string[] }>('/google/status'),
  lookup: (id: string, data: { spreadsheetId: string; sheetName?: string; keyColumn?: string; value: string }) =>
    request<{
      found: boolean;
      rowNumber?: number;
      row?: Record<string, string>;
      fields?: Record<string, string>;
      rowText?: string;
      headers?: string[];
    }>(`/google/${id}/lookup`, { method: 'POST', body: JSON.stringify(data) }),
  sheetPreview: (id: string, spreadsheetId: string, sheetName?: string) => {
    const qs = new URLSearchParams({ spreadsheetId });
    if (sheetName) qs.set('sheetName', sheetName);
    return request<{
      tabs: string[];
      tab: string;
      headers: string[];
      sampleRows: string[][];
      suggestedKeyColumn: string;
    }>(`/google/${id}/sheet-preview?${qs.toString()}`);
  },
  spreadsheets: (id: string) =>
    request<{ files: Array<{ id: string; name: string; modifiedTime?: string }> }>(`/google/${id}/spreadsheets`),
  start: (data: { services: string[]; integrationId?: string | null }) =>
    request<{ url: string }>('/google/oauth/start', { method: 'POST', body: JSON.stringify(data) }),
  test: (id: string, data: { service?: string; to?: string; spreadsheetId?: string; range?: string }) =>
    request<{ success: boolean; message?: string; messageId?: string }>(`/google/${id}/test`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

export const integrationApi = {
  types: () =>
    request<Array<{ type: string; label: string; category: string; description: string }>>('/integrations/types'),
  list: (type?: string) => {
    const qs = type ? `?type=${type}` : '';
    return request<unknown[]>(`/integrations${qs}`);
  },
  get: (id: string) => request<unknown>(`/integrations/${id}`),
  create: (data: Record<string, unknown>) =>
    request<unknown>('/integrations', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: Record<string, unknown>) =>
    request<unknown>(`/integrations/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  connect: (id: string) => request<unknown>(`/integrations/${id}/connect`, { method: 'POST' }),
  testEmail: (id: string, to: string) =>
    request<{ success: boolean; messageId?: string }>(`/integrations/${id}/test-email`, {
      method: 'POST',
      body: JSON.stringify({ to }),
    }),
  test: (id: string) =>
    request<{ success: boolean; statusCode?: number; latencyMs?: number; message: string }>(
      `/integrations/${id}/test`,
      { method: 'POST' },
    ),
  disconnect: (id: string) => request<unknown>(`/integrations/${id}/disconnect`, { method: 'POST' }),
  delete: (id: string) => request<void>(`/integrations/${id}`, { method: 'DELETE' }),
};

// =============================================================================
// Sales Pipeline CRM Deals
// =============================================================================

export interface DealRecord {
  id: string;
  businessId?: string;
  title: string;
  contactName: string;
  contactPhone: string;
  contactId?: string | null;
  conversationId?: string | null;
  company: string | null;
  /** YYYY-MM-DD */
  expectedCloseDate: string | null;
  amount: number;
  stage: 'lead' | 'contacted' | 'qualified' | 'proposal' | 'negotiation' | 'won' | 'lost';
  priority: 'low' | 'medium' | 'high';
  assignedTo: string;
  notes?: string | null;
  tags?: string[] | null;
  createdAt: string;
  updatedAt: string;
}

export interface CrmContact {
  id: string;
  name: string | null;
  phone: string | null;
  waContactId: string;
}

export const crmContactApi = {
  list: (search?: string) => {
    const qs = search ? `?search=${encodeURIComponent(search)}&limit=200` : '?limit=200';
    return request<CrmContact[]>(`/contacts${qs}`);
  },
};

export interface PipelineMetrics {
  totalValue: number;
  activeCount: number;
  wonCount: number;
  lostCount: number;
  winRate: number;
  byStage: Record<string, { count: number; totalAmount: number }>;
}

export const dealsApi = {
  list: (params?: { stage?: string; priority?: string; search?: string }) => {
    const q = new URLSearchParams();
    if (params?.stage) q.set('stage', params.stage);
    if (params?.priority) q.set('priority', params.priority);
    if (params?.search) q.set('search', params.search);
    const qs = q.toString() ? `?${q.toString()}` : '';
    return request<DealRecord[]>(`/deals${qs}`);
  },
  get: (id: string) => request<DealRecord>(`/deals/${id}`),
  metrics: () => request<PipelineMetrics>('/deals/metrics'),
  create: (data: Partial<DealRecord>) => request<DealRecord>('/deals', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: Partial<DealRecord>) =>
    request<DealRecord>(`/deals/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  delete: (id: string) => request<void>(`/deals/${id}`, { method: 'DELETE' }),
};

/** A staff follow-up task: typed by hand, or raised when a deal-stage follow-up runs out or the customer replies. */
export interface ReminderRecord {
  id: string;
  dealId: string | null;
  conversationId: string | null;
  reason: 'manual' | 'sequence_exhausted' | 'customer_replied';
  title: string;
  notes: string | null;
  assignedTo: string;
  dueAt: string;
  status: 'open' | 'done';
  notifiedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export const remindersApi = {
  list: (params?: { status?: 'open' | 'done'; dealId?: string }) => {
    const q = new URLSearchParams();
    if (params?.status) q.set('status', params.status);
    if (params?.dealId) q.set('dealId', params.dealId);
    const qs = q.toString() ? `?${q.toString()}` : '';
    return request<ReminderRecord[]>(`/reminders${qs}`);
  },
  create: (data: { title: string; dueAt: string; dealId?: string; assignedTo?: string; notes?: string }) =>
    request<ReminderRecord>('/reminders', { method: 'POST', body: JSON.stringify(data) }),
  update: (
    id: string,
    data: Partial<{ title: string; dueAt: string; assignedTo: string; notes: string; status: 'open' | 'done' }>,
  ) => request<ReminderRecord>(`/reminders/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  delete: (id: string) => request<void>(`/reminders/${id}`, { method: 'DELETE' }),
};

// =============================================================================
// AI Assistant & Copilot API
// =============================================================================

export type AgentPlatform = 'flowise' | 'n8n' | 'dify' | 'langchain' | 'botpress' | 'custom';

export interface AiAgent {
  id: string;
  name: string;
  role: string;
  description: string | null;
  model: string;
  temperature: number;
  systemPrompt: string | null;
  status: 'active' | 'paused' | 'draft';
  autonomous: boolean;
  triggerKeywords: string[];
  sessionId: string | null;
  conversationsHandled: number;
  isExternal: boolean;
  externalPlatform: AgentPlatform | null;
  externalWebhookUrl: string | null;
  hasAuthHeader: boolean;
  responseJsonPath: string | null;
  externalStatus: 'connected' | 'error' | null;
  lastPingMs: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiAgentInput {
  name?: string;
  role?: string;
  description?: string | null;
  model?: string;
  temperature?: number;
  systemPrompt?: string | null;
  status?: 'active' | 'paused' | 'draft';
  autonomous?: boolean;
  triggerKeywords?: string[];
  sessionId?: string | null;
  isExternal?: boolean;
  externalPlatform?: AgentPlatform | null;
  externalWebhookUrl?: string | null;
  /** '' clears the stored header; omit to keep it. */
  externalAuthHeader?: string;
  responseJsonPath?: string | null;
}

export type VoiceLanguageCode = 'gu-IN' | 'hi-IN' | 'en-IN';

export interface AiVoicesResponse {
  configured: boolean;
  languages: { code: VoiceLanguageCode; label: string; voices: { id: string; label: string }[] }[];
}

export const aiAgentsApi = {
  list: () => request<AiAgent[]>('/ai/agents'),
  create: (data: AiAgentInput & { name: string }) =>
    request<AiAgent>('/ai/agents', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: AiAgentInput) =>
    request<AiAgent>(`/ai/agents/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  delete: (id: string) => request<void>(`/ai/agents/${id}`, { method: 'DELETE' }),
  build: (prompt: string) => request<AiAgent>('/ai/agents/build', { method: 'POST', body: JSON.stringify({ prompt }) }),
  test: (id: string, message: string, history?: { role: 'user' | 'assistant'; content: string }[]) =>
    request<{ reply: string; latencyMs: number }>(`/ai/agents/${id}/test`, {
      method: 'POST',
      body: JSON.stringify({ message, history }),
    }),
  ping: (id: string) =>
    request<{ ok: boolean; latencyMs: number; reply?: string; error?: string }>(`/ai/agents/${id}/ping`, {
      method: 'POST',
    }),
  voices: () => request<AiVoicesResponse>('/ai/voices'),
  voicePreview: (data: { text: string; language: VoiceLanguageCode; voice: string }) =>
    request<{ audio: string; mimeType: 'audio/wav' }>('/ai/voice/preview', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

export type CopilotMessage = { role: 'customer' | 'agent'; text: string };
export type CopilotTone = 'professional' | 'friendly' | 'short' | 'sales';

export const aiCopilotApi = {
  summary: (messages: CopilotMessage[], contactName?: string) =>
    request<{ summary: string; sentiment: 'positive' | 'neutral' | 'urgent' }>('/ai/copilot', {
      method: 'POST',
      body: JSON.stringify({ task: 'summary', contactName, messages }),
    }),
  replies: (messages: CopilotMessage[], contactName?: string) =>
    request<{ replies: { tag: string; text: string }[] }>('/ai/copilot', {
      method: 'POST',
      body: JSON.stringify({ task: 'replies', contactName, messages }),
    }),
  rewrite: (text: string, tone: CopilotTone, messages?: CopilotMessage[]) =>
    request<{ text: string }>('/ai/copilot', {
      method: 'POST',
      body: JSON.stringify({ task: 'rewrite', text, tone, messages }),
    }),
  translate: (text: string, language: string) =>
    request<{ text: string }>('/ai/copilot', {
      method: 'POST',
      body: JSON.stringify({ task: 'translate', text, language }),
    }),
};

// =============================================================================
// Message Studio API
// =============================================================================

// WhatsApp Forms API
// =============================================================================

export const whatsappFormApi = {
  list: () => request<WhatsAppForm[]>('/whatsapp-forms'),
  get: (id: string) => request<WhatsAppForm>(`/whatsapp-forms/${encodeURIComponent(id)}`),
  create: (input: { name: string; category: FlowCategory; definition: FormDefinition }) =>
    request<WhatsAppForm>('/whatsapp-forms', { method: 'POST', body: JSON.stringify(input) }),
  update: (id: string, input: { name?: string; category?: FlowCategory; definition?: FormDefinition }) =>
    request<WhatsAppForm>(`/whatsapp-forms/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }),
  remove: (id: string) => request<void>(`/whatsapp-forms/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  submissions: (id: string) =>
    request<WhatsAppFormSubmission[]>(`/whatsapp-forms/${encodeURIComponent(id)}/submissions`),
  publish: (id: string, sessionId: string) =>
    request<PublishResult>(`/whatsapp-forms/${encodeURIComponent(id)}/publish`, {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    }),
  send: (id: string, input: { sessionId: string; phone: string; bodyText?: string }) =>
    request<{ messageId: string }>(`/whatsapp-forms/${encodeURIComponent(id)}/send`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
};

// =============================================================================
// Sales Agent API
// =============================================================================

const listQuery = (params: { page: number; status?: string; q?: string }) =>
  `?${new URLSearchParams(Object.entries(params).flatMap(([k, v]) => (v ? [[k, String(v)]] : []))).toString()}`;

export const salesAgentApi = {
  overview: () => request<SalesOverview>('/sales-agent/overview'),
  getConfig: () => request<{ config: SalesAgentConfig; channels: SalesChannelName[] }>('/sales-agent/config'),
  updateConfig: (input: Partial<SalesAgentConfig> & { confirm?: string }) =>
    request<SalesAgentConfig>('/sales-agent/config', { method: 'PUT', body: JSON.stringify(input) }),
  pause: (paused: boolean) =>
    request<{ sendingPaused: boolean }>('/sales-agent/pause', { method: 'POST', body: JSON.stringify({ paused }) }),
  run: () => request<Record<string, unknown>>('/sales-agent/run', { method: 'POST' }),
  companies: () => request<SalesCompany[]>('/sales-agent/companies'),
  searches: () => request<SalesSearch[]>('/sales-agent/searches'),
  searchCompanies: (id: string) => request<SalesCompany[]>(`/sales-agent/searches/${encodeURIComponent(id)}/companies`),
  exportSearches: (id?: string) =>
    requestBlob(`/sales-agent/searches/export${id ? `?id=${encodeURIComponent(id)}` : ''}`),
  deleteSearches: (id?: string) =>
    request<{ searches: number; companies: number; prospects: number }>(
      `/sales-agent/searches${id ? `/${encodeURIComponent(id)}` : ''}`,
      { method: 'DELETE' },
    ),
  discover: (input: DiscoverInput) =>
    request<DiscoverJob>('/sales-agent/discover', { method: 'POST', body: JSON.stringify(input) }),
  regions: (country: string, parent?: string) =>
    request<Region[]>(
      `/sales-agent/regions?country=${encodeURIComponent(country)}${parent ? `&parent=${encodeURIComponent(parent)}` : ''}`,
    ),
  discoverStatus: () => request<DiscoverJob | null>('/sales-agent/discover/status'),
  stopDiscover: () => request<DiscoverJob | null>('/sales-agent/discover/stop', { method: 'POST' }),
  prospects: (page: number, status: string, q: string) =>
    request<SalesPage<SalesProspect>>(`/sales-agent/prospects${listQuery({ page, status, q })}`),
  addProspects: (prospects: NewProspect[]) =>
    request<{ added: number; skipped: number; invalid: number }>('/sales-agent/prospects', {
      method: 'POST',
      body: JSON.stringify({ prospects }),
    }),
  webSearch: (query: string, platform: WebPlatform, place: string) =>
    request<WebHit[]>('/sales-agent/web-search', { method: 'POST', body: JSON.stringify({ query, platform, place }) }),
  startOutreach: (ids: string[]) =>
    request<{ started: number }>('/sales-agent/prospects/start', { method: 'POST', body: JSON.stringify({ ids }) }),
  optOutProspect: (id: string) =>
    request<void>(`/sales-agent/prospects/${encodeURIComponent(id)}/opt-out`, { method: 'POST' }),
  whatsappTemplates: () =>
    request<{ needed: boolean; templates: SalesTemplateOption[] }>('/sales-agent/whatsapp/templates'),
  replyInConversation: (id: string, text: string) =>
    request<SalesConversation>(`/sales-agent/conversations/${encodeURIComponent(id)}/reply`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  removeProspect: (id: string) =>
    request<void>(`/sales-agent/prospects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  outbox: (page: number, status: string) =>
    request<SalesPage<SalesOutboxItem>>(`/sales-agent/outbox${listQuery({ page, status })}`),
  approve: (id: string) =>
    request<unknown>(`/sales-agent/outbox/${encodeURIComponent(id)}/approve`, { method: 'POST' }),
  reject: (id: string) => request<unknown>(`/sales-agent/outbox/${encodeURIComponent(id)}/reject`, { method: 'POST' }),
  approveAll: () => request<{ approved: number; held: number }>('/sales-agent/outbox/approve-all', { method: 'POST' }),
  edit: (id: string, input: { subject?: string; body: string }) =>
    request<SalesOutboxItem>(`/sales-agent/outbox/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  conversations: (page: number) =>
    request<SalesPage<SalesConversation>>(`/sales-agent/conversations${listQuery({ page })}`),
  setConversationStatus: (id: string, status: SalesConversation['status']) =>
    request<SalesConversation>(`/sales-agent/conversations/${encodeURIComponent(id)}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status }),
    }),
  activity: () => request<SalesActivity[]>('/sales-agent/activity'),
};

export const googleBusinessApi = {
  overview: () => request<GbpOverview>('/google-business/overview'),
  getConfig: () =>
    request<{ config: GbpConfig; connections: Array<{ id: string; name: string; status: string }> }>(
      '/google-business/config',
    ),
  updateConfig: (input: Partial<GbpConfig>) =>
    request<GbpConfig>('/google-business/config', { method: 'PUT', body: JSON.stringify(input) }),
  accounts: (integrationId: string) =>
    request<Array<{ name: string; accountName: string; type: string }>>(
      `/google-business/accounts?integrationId=${encodeURIComponent(integrationId)}`,
    ),
  locations: (integrationId: string, account: string) =>
    request<GbpLocation[]>(
      `/google-business/locations?integrationId=${encodeURIComponent(integrationId)}&account=${encodeURIComponent(account)}`,
    ),
  sync: () => request<GbpSyncSummary>('/google-business/sync', { method: 'POST' }),
  reviews: (filter: { status?: string; stars?: number; location?: string; search?: string } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filter)) if (v) qs.set(k, String(v));
    const query = qs.toString();
    return request<GbpReview[]>(`/google-business/reviews${query ? `?${query}` : ''}`);
  },
  redraft: (id: string) =>
    request<GbpReview>(`/google-business/reviews/${encodeURIComponent(id)}/draft`, { method: 'POST' }),
  saveDraft: (id: string, text: string) =>
    request<GbpReview>(`/google-business/reviews/${encodeURIComponent(id)}/draft`, {
      method: 'PUT',
      body: JSON.stringify({ text }),
    }),
  publish: (id: string, text?: string) =>
    request<GbpReview>(`/google-business/reviews/${encodeURIComponent(id)}/publish`, {
      method: 'POST',
      body: JSON.stringify(text === undefined ? {} : { text }),
    }),
  publishAll: (ids: string[]) =>
    request<{ published: number; failed: number }>('/google-business/reviews/publish-all', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),
  deleteReply: (id: string) =>
    request<GbpReview>(`/google-business/reviews/${encodeURIComponent(id)}/reply`, { method: 'DELETE' }),
  skip: (id: string, skipped: boolean) =>
    request<GbpReview>(`/google-business/reviews/${encodeURIComponent(id)}/skip`, {
      method: 'POST',
      body: JSON.stringify({ skipped }),
    }),
  requestReviews: (input: {
    sessionId: string;
    locationName?: string;
    message?: string;
    contacts: Array<{ name?: string; phone: string }>;
  }) =>
    request<{ sent: number; failed: Array<{ phone: string; error: string }> }>('/google-business/review-requests', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  writePost: (topic: string) =>
    request<{ summary: string }>('/google-business/posts/write', { method: 'POST', body: JSON.stringify({ topic }) }),
  createPost: (input: { summary: string; url?: string; locationNames?: string[] }) =>
    request<{ posted: string[]; failed: Array<{ name?: string; location: string; error: string }> }>(
      '/google-business/posts',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    ),
};

export const growthApi = {
  settings: () => request<GrowthSettings>('/growth/settings'),
  saveSettings: (input: GrowthSettingsInput) =>
    request<GrowthSettings>('/growth/settings', { method: 'PUT', body: JSON.stringify(input) }),
  links: () => request<GrowthLink[]>('/growth/links'),
  saveLink: (input: GrowthLinkInput, id?: string) =>
    request<GrowthLink>(id ? `/growth/links/${encodeURIComponent(id)}` : '/growth/links', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(input),
    }),
  deleteLink: (id: string) => request<void>(`/growth/links/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  linkQr: (id: string, base: string) =>
    requestBlob(`/growth/links/${encodeURIComponent(id)}/qr.svg?base=${encodeURIComponent(base)}`),
  greetings: () => request<GreetingLogEntry[]>('/growth/greetings'),
  previewSummary: () => request<SummaryPreview>('/growth/summary/preview'),
  sendSummary: () => request<{ text: string }>('/growth/summary/send', { method: 'POST' }),
  compliance: (days: number) => request<ComplianceReport>(`/growth/compliance?days=${days}`),
};

export const libraryApi = {
  overview: () => request<LibraryOverview>('/library/overview'),
  items: () => request<LibraryItem[]>('/library/items'),
  saveItem: (input: LibraryItemInput, id?: string) =>
    request<LibraryItem>(id ? `/library/items/${encodeURIComponent(id)}` : '/library/items', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(input),
    }),
  deleteItem: (id: string) => request<void>(`/library/items/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  itemMedia: (id: string) => requestBlob(`/library/items/${encodeURIComponent(id)}/media`),
  postNow: (id: string, target: LibraryTarget) =>
    request<LibraryRun>(`/library/items/${encodeURIComponent(id)}/post`, {
      method: 'POST',
      body: JSON.stringify(target),
    }),
  write: (input: { topic: string; language?: string; format?: 'status' | 'message'; tone?: string }) =>
    request<{ text: string }>('/library/write', { method: 'POST', body: JSON.stringify(input) }),
  automations: () => request<LibraryAutomation[]>('/library/automations'),
  saveAutomation: (input: LibraryAutomationInput, id?: string) =>
    request<LibraryAutomation>(id ? `/library/automations/${encodeURIComponent(id)}` : '/library/automations', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(input),
    }),
  toggleAutomation: (id: string, enabled: boolean) =>
    request<LibraryAutomation>(`/library/automations/${encodeURIComponent(id)}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    }),
  runAutomation: (id: string) =>
    request<LibraryRun>(`/library/automations/${encodeURIComponent(id)}/run`, { method: 'POST' }),
  deleteAutomation: (id: string) =>
    request<void>(`/library/automations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  runs: () => request<LibraryRun[]>('/library/runs'),
};

export const messageStudioApi = {
  capabilities: (sessionId?: string) =>
    request<StudioCapabilities>(
      `/message-studio/capabilities${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''}`,
    ),
  templates: (sessionId: string, refresh = false) =>
    request<{ templates: StudioTemplate[] | null; reason?: string }>(
      `/message-studio/templates?sessionId=${encodeURIComponent(sessionId)}${refresh ? '&refresh=true' : ''}`,
    ),
  editTemplate: (templateId: string, input: NewMetaTemplate) =>
    request<{ id: string; status: string }>(`/message-studio/templates/${encodeURIComponent(templateId)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  createTemplate: (input: NewMetaTemplate) =>
    request<{ id: string; status: string }>('/message-studio/templates', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  sendTemplate: (input: {
    sessionId: string;
    phone: string;
    contactName?: string;
    metaTemplate: NonNullable<NonNullable<Campaign['messageOptions']>['metaTemplate']>;
  }) =>
    request<{ messageId: string }>('/message-studio/templates/send', { method: 'POST', body: JSON.stringify(input) }),
  uploadImage: (input: { sessionId: string; base64: string; mimetype: string; filename?: string }) =>
    request<{ id: string }>('/message-studio/media', { method: 'POST', body: JSON.stringify(input) }),
  templateAdvice: (input: {
    category: 'MARKETING' | 'UTILITY';
    language: string;
    headerText?: string;
    body: string;
    footer?: string;
    buttons?: string[];
    explainIn?: 'en' | 'gu';
  }) => request<TemplateAdvice>('/message-studio/templates/advice', { method: 'POST', body: JSON.stringify(input) }),
  autoTests: () =>
    request<{ testPhone: string | null; autoTests: TemplateAutoTest[] }>('/message-studio/templates/auto-tests'),
  retryAutoTest: (input: { sessionId: string; name: string; language: string }) =>
    request<TemplateAutoTest>('/message-studio/templates/auto-tests/retry', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  validate: (input: { kind: StudioKind; content: StudioContent; sessionId?: string }, signal?: AbortSignal) =>
    request<ValidationResult>('/message-studio/validate', { method: 'POST', body: JSON.stringify(input), signal }),
  list: (
    filters: { status?: 'draft' | 'ready' | 'archived' | 'active'; search?: string; sort?: 'updated' | 'recent' } = {},
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) qs.set(k, v);
    const query = qs.toString();
    return request<StudioMessage[]>(`/message-studio/messages${query ? `?${query}` : ''}`);
  },
  published: () => request<PublishedStudioMessage[]>('/message-studio/messages/published'),
  get: (id: string) => request<StudioMessage>(`/message-studio/messages/${encodeURIComponent(id)}`),
  create: (input: { name: string; kind: StudioKind; content: StudioContent; presetKey?: string; sessionId?: string }) =>
    request<StudioMessage>('/message-studio/messages', { method: 'POST', body: JSON.stringify(input) }),
  update: (id: string, input: { name?: string; content?: StudioContent; sessionId?: string }) =>
    request<StudioMessage>(`/message-studio/messages/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  duplicate: (id: string) =>
    request<StudioMessage>(`/message-studio/messages/${encodeURIComponent(id)}/duplicate`, { method: 'POST' }),
  publish: (id: string, sessionId: string) =>
    request<StudioMessage>(`/message-studio/messages/${encodeURIComponent(id)}/publish`, {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    }),
  unpublish: (id: string) =>
    request<StudioMessage>(`/message-studio/messages/${encodeURIComponent(id)}/unpublish`, { method: 'POST' }),
  archive: (id: string, force = false) =>
    request<StudioMessage>(`/message-studio/messages/${encodeURIComponent(id)}/archive`, {
      method: 'POST',
      body: JSON.stringify({ force }),
    }),
  restore: (id: string) =>
    request<StudioMessage>(`/message-studio/messages/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  testSend: (id: string, input: { sessionId: string; phone: string; confirm: true }) =>
    request<StudioTestResult>(`/message-studio/messages/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  testStatus: (id: string) =>
    request<{ lastTest: StudioTestResult | null; statuses: Record<string, string> }>(
      `/message-studio/messages/${encodeURIComponent(id)}/test-status`,
    ),
  products: (
    filters: { search?: string; category?: string; page?: number; limit?: number; archived?: boolean } = {},
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v !== undefined && v !== '') qs.set(k, String(v));
    const query = qs.toString();
    return request<{ items: StudioProduct[]; total: number; page: number; limit: number; categories: string[] }>(
      `/message-studio/products${query ? `?${query}` : ''}`,
    );
  },
  createProduct: (input: Partial<StudioProduct>) =>
    request<StudioProduct>('/message-studio/products', { method: 'POST', body: JSON.stringify(input) }),
  updateProduct: (id: string, input: Partial<StudioProduct>) =>
    request<StudioProduct>(`/message-studio/products/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  settings: () => request<{ metaCatalogId: string | null }>('/message-studio/settings'),
  updateSettings: (input: { metaCatalogId: string }) =>
    request<{ metaCatalogId: string | null }>('/message-studio/settings', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
};

// =============================================================================
// Customer care: missed-call follow-up and the WhatsApp → AI assistant link
// =============================================================================

export interface CustomerCareSettings {
  ownerName: string;
  missedCall: {
    enabled: boolean;
    sessionId: string;
    message: string;
    includeWhatsappCalls: boolean;
    callOnNoReply: boolean;
    waitMinutes: number;
    voiceAgentId: string;
    callGreeting: string;
  };
  assistant: {
    enabled: boolean;
    sessionId: string;
    message: string;
    cooldownHours: number;
    instructions: string;
  };
}

export interface MissedCallRow {
  id: string;
  phone: string;
  name: string | null;
  source: 'phone' | 'whatsapp';
  status: 'new' | 'messaged' | 'replied' | 'called' | 'skipped' | 'failed';
  messagedAt: string | null;
  callDueAt: string | null;
  repliedAt: string | null;
  aiCallId: string | null;
  error: string | null;
  createdAt: string;
}

export interface AssistantTurn {
  role: 'user' | 'assistant';
  content: string;
  at: string;
}

export const customerCareApi = {
  settings: () => request<CustomerCareSettings>('/customer-care/settings'),
  saveSettings: (input: Partial<CustomerCareSettings>) =>
    request<CustomerCareSettings>('/customer-care/settings', { method: 'PUT', body: JSON.stringify(input) }),
  missedCalls: () => request<MissedCallRow[]>('/customer-care/missed-calls'),
  reportMissedCall: (phone: string, name?: string) =>
    request<MissedCallRow>('/customer-care/missed-calls', { method: 'POST', body: JSON.stringify({ phone, name }) }),
};

/** The customer-facing assistant page: no API key, the token in the link is the access. */
async function assistantRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}/assistant/${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json' },
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data as { message?: string } | null)?.message ?? `Request failed (${res.status})`);
  return data as T;
}

export const assistantApi = {
  view: (token: string) => assistantRequest<{ title: string; transcript: AssistantTurn[] }>(encodeURIComponent(token)),
  chat: (token: string, message: string) =>
    assistantRequest<{ reply: string; transcript: AssistantTurn[] }>(`${encodeURIComponent(token)}/chat`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),
  voice: (token: string) =>
    assistantRequest<{ callId: string; token: string; path: string }>(`${encodeURIComponent(token)}/voice`, {
      method: 'POST',
    }),
};

const social = (path = '') => '/social-automation' + path;
const yt = (path: string) => '/social-automation/youtube' + path;

export const youtubeStudioApi = {
  settings: (accountId: string) =>
    request<{ settings: YoutubeSettings; quota: YoutubeQuota }>(yt(`/${encodeURIComponent(accountId)}/settings`)),
  saveSettings: (accountId: string, settings: YoutubeSettings) =>
    request<YoutubeSettings>(yt(`/${encodeURIComponent(accountId)}/settings`), {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),
  stats: (accountId: string) => request<YoutubeStats>(yt(`/${encodeURIComponent(accountId)}/stats`)),
  sendReport: (accountId: string) =>
    request<{ text: string }>(yt(`/${encodeURIComponent(accountId)}/report`), { method: 'POST' }),
  playlists: (accountId: string) =>
    request<Array<{ id: string; title: string }>>(yt(`/${encodeURIComponent(accountId)}/playlists`)),
  resolveChannel: (accountId: string, input: string) =>
    request<{ channelId: string; title: string }>(yt(`/${encodeURIComponent(accountId)}/resolve-channel`), {
      method: 'POST',
      body: JSON.stringify({ input }),
    }),
  bulkReplace: (accountId: string, input: { find: string; replace: string; dryRun: boolean }) =>
    request<BulkReplaceResult>(yt(`/${encodeURIComponent(accountId)}/bulk-replace`), {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  /** Multipart: the video "file" (optional when sourceUrl is set) plus the series fields. */
  split: (form: FormData) => request<SplitJob>(yt('/split'), { method: 'POST', body: form }),
  jobs: () => request<SplitJob[]>(yt('/split-jobs')),
  aiMetadata: (notes: string, language: string) =>
    request<{ title: string; description: string; tags: string[] }>(yt('/ai-metadata'), {
      method: 'POST',
      body: JSON.stringify({ notes, language }),
    }),
  unanswered: () => request<SocialCommentLog[]>(yt('/comments/unanswered')),
  reply: (logId: string, text: string) =>
    request<{ ok: boolean }>(yt(`/comments/${encodeURIComponent(logId)}/reply`), {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
};
const socialId = (kind: string, id: string, rest = '') => social(`/${kind}/${encodeURIComponent(id)}${rest}`);

const postJson = <T>(endpoint: string, body: unknown) =>
  request<T>(endpoint, { method: 'POST', body: JSON.stringify(body) });

/** Scraping section: one page and site maps answer directly; the rest start a job that is polled. */
export const scrapingApi = {
  scrape: (url: string, options: PageOptions) => postJson<ScrapedPage>('/scraper/scrape', { url, ...options }),
  map: (input: { url: string; search?: string; limit?: number; allowSubdomains?: boolean }) =>
    postJson<MapResult>('/scraper/map', input),
  crawl: (input: Record<string, unknown>) => postJson<ScrapeJob>('/scraper/crawl', input),
  batch: (urls: string[], options: PageOptions, webhookUrl?: string) =>
    postJson<ScrapeJob>('/scraper/batch', { urls, options, webhookUrl }),
  search: (query: string, limit: number, options: PageOptions, webhookUrl?: string) =>
    postJson<ScrapeJob>('/scraper/search', { query, limit, options, webhookUrl }),
  research: (question: string, maxPages: number) => postJson<ScrapeJob>('/scraper/research', { question, maxPages }),
  auto: (input: { url: string; want: string; maxPages: number; ignoreRobots: boolean }) =>
    postJson<ScrapeJob>('/scraper/auto', input),
  table: (input: Record<string, unknown>) => postJson<ScrapeJob>('/scraper/table', input),
  resume: (id: string) => postJson<ScrapeJob>(`/scraper/jobs/${encodeURIComponent(id)}/resume`, {}),
  screenshot: (pageId: string) => requestBlob(`/scraper/pages/${encodeURIComponent(pageId)}/screenshot`),
  agent: (input: { url: string; goal: string; maxSteps: number; vision?: boolean; proxy?: boolean }) =>
    postJson<ScrapeJob>('/scraper/agent', input),
  capabilities: () => request<{ proxy: boolean }>('/scraper/capabilities'),
  instagram: (kind: InstagramKind, q: string, cursor = '') =>
    request<InstagramResult>(`/scraper/instagram/${kind}?${new URLSearchParams({ q, ...(cursor && { cursor }) })}`),
  youtube: (kind: Exclude<YoutubeKind, 'commenters'>, q: string, cursor = '') =>
    request<YoutubeResult>(`/scraper/youtube/${kind}?${new URLSearchParams({ q, ...(cursor && { cursor }) })}`),
  telegram: (q: string, words = '', before = '') =>
    request<TelegramResult>(
      `/scraper/telegram?${new URLSearchParams({ q, ...(words && { words }), ...(before && { before }) })}`,
    ),
  xAccounts: () => request<XAccount[]>('/scraper/x/accounts'),
  /** X charges `account` for each record in the answer. */
  x: (kind: XKind, account: string, q: string, count = 10, cursor = '') =>
    request<XResult>(
      `/scraper/x/${kind}?${new URLSearchParams({ account, q, count: String(count), ...(cursor && { cursor }) })}`,
    ),
  facebook: (kind: FacebookKind, q: string, cursor = '') =>
    request<FacebookResult>(`/scraper/facebook/${kind}?${new URLSearchParams({ q, ...(cursor && { cursor }) })}`),
  threads: (kind: ThreadsKind, q: string, cursor = '') =>
    request<ThreadsResult>(`/scraper/threads/${kind}?${new URLSearchParams({ q, ...(cursor && { cursor }) })}`),
  threadsAccount: () => request<{ account: ThreadsAccount | null }>('/scraper/threads/account'),
  /** The address of Threads' own sign-in page; it sends the browser back to the Scraping page. */
  threadsConnect: () => request<{ url: string }>('/scraper/threads/connect', { method: 'POST' }),
  threadsDisconnect: () => request<{ success: boolean }>('/scraper/threads/account', { method: 'DELETE' }),
  youtubeAccounts: () => request<YoutubeAccount[]>('/scraper/youtube/accounts'),
  youtubeSubscribe: (accountId: string, channelId: string) =>
    postJson<{ already: boolean }>('/scraper/youtube/subscribe', { accountId, channelId }),
  buildProfiles: (lines: string[]) => postJson<ScrapeJob>('/scraper/profiles/build', { lines }),
  profiles: (q = '', offset = 0) =>
    request<{ total: number; profiles: Profile[] }>(
      `/scraper/profiles?${new URLSearchParams({ ...(q && { q }), offset: String(offset) })}`,
    ),
  removeProfile: (id: string) => request<void>(`/scraper/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  profileBrief: (id: string) =>
    request<Profile>(`/scraper/profiles/${encodeURIComponent(id)}/brief`, { method: 'POST' }),
  exportProfiles: (q = '') => requestBlob(`/scraper/profiles/export${q ? `?${new URLSearchParams({ q })}` : ''}`),
  jobs: () => request<ScrapeJob[]>('/scraper/jobs'),
  job: (id: string) => request<ScrapeJob>(`/scraper/jobs/${encodeURIComponent(id)}`),
  pages: (id: string, offset = 0) =>
    request<{ total: number; pages: PageRow[] }>(`/scraper/jobs/${encodeURIComponent(id)}/pages?offset=${offset}`),
  page: (id: string) => request<ScrapedPage>(`/scraper/pages/${encodeURIComponent(id)}`),
  stop: (id: string) => postJson<ScrapeJob>(`/scraper/jobs/${encodeURIComponent(id)}/stop`, {}),
  remove: (id: string) => request<void>(`/scraper/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  exportJob: (id: string, format: 'json' | 'csv' | 'md') =>
    requestBlob(`/scraper/jobs/${encodeURIComponent(id)}/export?format=${format}`),
};

export const socialAutomationApi = {
  overview: () => request<SocialOverview>(social('/overview')),
  accounts: () => request<SocialAccount[]>(social('/accounts')),
  /** LinkedIn sign-in link; the browser goes there and comes back to Social Automation. */
  linkedinConnect: () => request<{ url: string }>(social('/linkedin/connect')),
  instagramConnect: () => request<{ url: string }>(social('/instagram/connect')),
  createAccount: (input: SocialAccountInput) =>
    request<SocialAccount>(social('/accounts'), { method: 'POST', body: JSON.stringify(input) }),
  updateAccount: (id: string, input: Partial<SocialAccountInput> & { status?: 'connected' | 'disconnected' }) =>
    request<SocialAccount>(socialId('accounts', id), { method: 'PUT', body: JSON.stringify(input) }),
  deleteAccount: (id: string) => request<{ success: boolean }>(socialId('accounts', id), { method: 'DELETE' }),
  analytics: (accountId: string, days = 90) =>
    request<InstagramAnalytics>(socialId('analytics', accountId, `?days=${days}`)),
  refreshAnalytics: (accountId: string) =>
    request<{ posts: number }>(socialId('analytics', accountId, '/refresh'), { method: 'POST' }),
  contentProfile: (accountId: string) => request<ContentProfile>(socialId('content', accountId, '/profile')),
  trendIdeas: (accountId: string, notes: string) =>
    request<{ ideas: TrendIdea[] }>(socialId('content', accountId, '/trends'), {
      method: 'POST',
      body: JSON.stringify({ notes }),
    }),
  competitors: (accountId: string) =>
    request<{ competitors: CompetitorRow[] }>(socialId('growth', accountId, '/competitors')),
  instagramPosts: (accountId: string, username: string, max: number) =>
    request<InstagramFoundAccount>(
      socialId('growth', accountId, `/instagram/${encodeURIComponent(username)}/posts?max=${max}`),
    ),
  instagramPostsZip: (accountId: string, username: string, max: number) =>
    requestBlob(socialId('growth', accountId, `/instagram/${encodeURIComponent(username)}/export?max=${max}`)),
  hashtagUsage: (accountId: string) => request<HashtagUsage>(socialId('growth', accountId, '/hashtags')),
  searchHashtag: (accountId: string, hashtag: string) =>
    request<HashtagResult>(socialId('growth', accountId, '/hashtags'), {
      method: 'POST',
      body: JSON.stringify({ hashtag }),
    }),
  saveContentProfile: (accountId: string, profile: ContentProfile) =>
    request<ContentProfile>(socialId('content', accountId, '/profile'), {
      method: 'PUT',
      body: JSON.stringify(profile),
    }),
  contentPlan: (accountId: string, month: string) =>
    request<ContentPlan>(socialId('content', accountId, `/plan/${encodeURIComponent(month)}`)),
  makeContentPlan: (accountId: string, month: string, postsPerWeek?: number) =>
    request<ContentPlan>(socialId('content', accountId, '/plan'), {
      method: 'POST',
      body: JSON.stringify({ month, postsPerWeek }),
    }),
  captionPack: (
    accountId: string,
    input: { topic: string; productType?: ContentProductType; language?: ContentLanguage },
  ) =>
    request<CaptionPack>(socialId('content', accountId, '/caption'), { method: 'POST', body: JSON.stringify(input) }),
  creative: (
    accountId: string,
    input: {
      photo: string;
      logo?: string;
      headline: string;
      subline?: string;
      shape?: 'square' | 'portrait' | 'story';
    },
  ) =>
    request<{ url: string }>(socialId('content', accountId, '/creative'), {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  reports: (accountId: string) => request<SocialReportSummary[]>(socialId('reports', accountId)),
  reportSettings: (accountId: string) => request<SocialReportSettings>(socialId('reports', accountId, '/settings')),
  saveReportSettings: (accountId: string, settings: SocialReportSettings) =>
    request<SocialReportSettings>(socialId('reports', accountId, '/settings'), {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),
  generateReport: (accountId: string, period: 'week' | 'month') =>
    request<SocialReportSummary>(socialId('reports', accountId), { method: 'POST', body: JSON.stringify({ period }) }),
  reportFile: (id: string, kind: 'html' | 'pdf') => requestBlob(socialId('report', id, `/${kind}`)),
  approvals: () => request<SocialPost[]>(social('/approvals')),
  /** `updatedAt` is the post as the person saw it: the server answers 409 when it changed since. */
  decidePost: (id: string, decision: 'approve' | 'reject', note?: string, updatedAt?: string) =>
    request<SocialPost>(socialId('posts', id, '/decision'), {
      method: 'POST',
      body: JSON.stringify({ decision, note, updatedAt }),
    }),
  approvalLink: (id: string) =>
    request<{ url: string; expiresAt: string }>(socialId('posts', id, '/approval-link'), { method: 'POST' }),
  /** Kill switch for the whole business: pauses or resumes every account. */
  setPaused: (paused: boolean) =>
    request<{ paused: boolean; accounts: number }>(social('/safety/pause'), {
      method: 'POST',
      body: JSON.stringify({ paused }),
    }),
  testAccount: (id: string) =>
    request<{ valid: boolean; name?: string; error?: string; webhookError?: string; messagesError?: string }>(
      socialId('accounts', id, '/test'),
      {
        method: 'POST',
      },
    ),
  aiCaption: (input: { platform: SocialPostInput['platform']; topic: string; language: string }) =>
    request<{ text: string; provider: string }>(social('/ai/caption'), { method: 'POST', body: JSON.stringify(input) }),
  aiImage: (input: { prompt: string; shape: 'square' | 'portrait' | 'story'; provider?: string }) =>
    request<{ url: string; provider: string }>(social('/ai/image'), { method: 'POST', body: JSON.stringify(input) }),
  aiImageProviders: () => request<Array<{ name: string; ready: boolean }>>(social('/ai/image/providers')),
  agentSettings: (accountId: string) => request<AgentSettings>(socialId('comment-agent', accountId, '/settings')),
  saveAgentSettings: (accountId: string, settings: AgentSettings) =>
    request<AgentSettings>(socialId('comment-agent', accountId, '/settings'), {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),
  commentQueue: () => request<SocialCommentLog[]>(social('/comment-agent/queue')),
  sendCommentReply: (id: string, text?: string) =>
    request<SocialCommentLog>(social(`/comment-agent/comments/${encodeURIComponent(id)}/send`), {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  dismissComment: (id: string) =>
    request<SocialCommentLog>(social(`/comment-agent/comments/${encodeURIComponent(id)}/dismiss`), { method: 'POST' }),
  dmWaiting: () => request<SocialDmThread[]>(social('/dm-agent/waiting')),
  resumeDmBot: (id: string) =>
    request<SocialDmThread>(social(`/dm-agent/threads/${encodeURIComponent(id)}/resume`), { method: 'POST' }),
  aiVideo: (input: { prompt: string; aspectRatio: '16:9' | '9:16' | '1:1' }) =>
    request<{ requestId: string }>(social('/ai/video'), { method: 'POST', body: JSON.stringify(input) }),
  aiVideoStatus: (requestId: string) =>
    request<{ status: 'pending' | 'done' | 'failed'; url?: string; error?: string }>(
      social(`/ai/video/${encodeURIComponent(requestId)}`),
    ),
  posts: () => request<SocialPost[]>(social('/posts')),
  createPost: (input: SocialPostInput) =>
    request<SocialPost>(social('/posts'), { method: 'POST', body: JSON.stringify(input) }),
  updatePost: (
    id: string,
    input: Partial<Omit<SocialPostInput, 'platform' | 'publishNow' | 'accountId'>> & { status?: 'draft' | 'scheduled' },
  ) => request<SocialPost>(socialId('posts', id), { method: 'PUT', body: JSON.stringify(input) }),
  publishPostNow: (id: string) => request<SocialPost>(socialId('posts', id, '/publish-now'), { method: 'POST' }),
  /** For a post with status 'unknown': a person looked and says whether it is on the account. */
  resolvePost: (id: string, live: boolean) =>
    request<SocialPost>(socialId('posts', id, '/resolve'), { method: 'POST', body: JSON.stringify({ live }) }),
  deletePost: (id: string) => request<{ success: boolean }>(socialId('posts', id), { method: 'DELETE' }),
  rules: () => request<SocialCommentRule[]>(social('/rules')),
  createRule: (input: SocialRuleInput) =>
    request<SocialCommentRule>(social('/rules'), { method: 'POST', body: JSON.stringify(input) }),
  updateRule: (id: string, input: Partial<SocialRuleInput>) =>
    request<SocialCommentRule>(socialId('rules', id), { method: 'PUT', body: JSON.stringify(input) }),
  toggleRule: (id: string, enabled: boolean) =>
    request<SocialCommentRule>(socialId('rules', id, '/toggle'), {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),
  deleteRule: (id: string) => request<{ success: boolean }>(socialId('rules', id), { method: 'DELETE' }),
  simulateComment: (input: { commentText: string; platform?: string; postId?: string; fromUserName?: string }) =>
    request<SimulateCommentResult>(social('/simulate-comment'), { method: 'POST', body: JSON.stringify(input) }),
  logs: (limit = 50) => request<SocialCommentLog[]>(social('/logs?limit=' + limit)),
  inbox: (platform: SocialPlatform) => request<SocialThread[]>(social('/inbox?platform=' + platform)),
  threadMessages: (accountId: string, threadId: string) =>
    request<SocialMessage[]>(socialId('inbox', accountId, '/' + encodeURIComponent(threadId))),
  sendMessage: (accountId: string, threadId: string, text: string) =>
    request<SocialMessage>(socialId('inbox', accountId, '/' + encodeURIComponent(threadId)), {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  sendMedia: (accountId: string, threadId: string, file: { base64: string; mimetype: string; filename?: string }) =>
    request<SocialMessage>(socialId('inbox', accountId, '/' + encodeURIComponent(threadId) + '/media'), {
      method: 'POST',
      body: JSON.stringify(file),
    }),
  broadcastAudience: (platform: SocialPlatform) =>
    request<{ count: number }>(social('/inbox/broadcast-audience?platform=' + platform)),
  broadcast: (platform: SocialPlatform, text: string) =>
    request<{ queued: number }>(social('/inbox/broadcast'), {
      method: 'POST',
      body: JSON.stringify({ platform, text }),
    }),
};

export const metaAdsApi = {
  account: () => request<MetaAdsAccount>('/social-automation/ads/account'),
  connect: (adAccountId: string, accessToken: string) =>
    request<MetaAdsAccount>('/social-automation/ads/account', {
      method: 'POST',
      body: JSON.stringify({ adAccountId, accessToken }),
    }),
  updateSettings: (input: { pageId?: string; instagramUserId?: string }) =>
    request<MetaAdsAccount>('/social-automation/ads/account', { method: 'PUT', body: JSON.stringify(input) }),
  disconnect: () => request<{ success: boolean }>('/social-automation/ads/account', { method: 'DELETE' }),
  pages: () => request<MetaAdsPage[]>('/social-automation/ads/pages'),
  campaigns: (range: AdDateRange) =>
    request<AdCampaignList>(`/social-automation/ads/campaigns?range=${encodeURIComponent(range)}`),
  create: (input: CreateAdCampaignInput) =>
    request<{ success: boolean; campaignId: string }>('/social-automation/ads/campaigns', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  setStatus: (id: string, status: 'ACTIVE' | 'PAUSED') =>
    request<{ success: boolean }>(`/social-automation/ads/campaigns/${encodeURIComponent(id)}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status }),
    }),
  setBudget: (id: string, dailyBudget: number) =>
    request<{ success: boolean }>(`/social-automation/ads/campaigns/${encodeURIComponent(id)}/budget`, {
      method: 'PUT',
      body: JSON.stringify({ dailyBudget }),
    }),
  ads: (id: string) => request<AdInCampaign[]>(`/social-automation/ads/campaigns/${encodeURIComponent(id)}/ads`),
  locations: (q: string) => request<AdLocation[]>(`/social-automation/ads/locations?q=${encodeURIComponent(q)}`),
};

// ── WhatsApp tools: ad leads, calling, invoices ──
export interface AdLeadGroup {
  key: string;
  headline: string;
  sourceId: string | null;
  sourceUrl: string | null;
  sourceType: string;
  chats: number;
  people: number;
  lastAt: string;
}
export interface AdReferralRow {
  id: string;
  phone: string;
  customerName: string | null;
  sourceType: string;
  headline: string | null;
  firstMessage: string | null;
  createdAt: string;
}
export interface WaCallRow {
  id: string;
  phone: string;
  direction: string;
  status: 'ringing' | 'completed' | 'missed' | 'failed';
  durationSec: number;
  createdAt: string;
}
export interface InvoiceItem {
  name: string;
  qty: number;
  price: number;
}
export interface InvoiceRow {
  id: string;
  number: string;
  sessionId: string;
  customerName: string;
  phone: string;
  items: InvoiceItem[];
  gstPercent: number;
  totalPaise: number;
  status: 'paid' | 'unpaid';
  sendError: string | null;
  sentAt: string | null;
  createdAt: string;
}
export interface SellerDetails {
  sellerName: string;
  sellerGstin: string | null;
  sellerAddress: string | null;
}
export interface NewInvoice {
  sessionId: string;
  sellerName: string;
  sellerGstin?: string;
  sellerAddress?: string;
  customerName: string;
  phone: string;
  items: InvoiceItem[];
  gstPercent: number;
  status: 'paid' | 'unpaid';
  send: boolean;
}

export interface WaUsage {
  phone: string;
  tier: string | null;
  dailyLimit: number | null;
  peopleLast24h: number;
  freeRepliesUsed: number;
  freeRepliesLimit: number;
}

export const waToolsApi = {
  usage: (sessionId: string) => request<WaUsage>(`/wa-business/usage?sessionId=${encodeURIComponent(sessionId)}`),
  ads: (sessionId: string, days: number) =>
    request<{ total: number; people: number; ads: AdLeadGroup[]; recent: AdReferralRow[] }>(
      `/wa-business/ads?sessionId=${encodeURIComponent(sessionId)}&days=${days}`,
    ),
  calls: (sessionId: string) =>
    request<{
      enabled: boolean;
      callButtonVisible: boolean;
      settingsError: string | null;
      recent: WaCallRow[];
      missed: number;
    }>(`/wa-business/calls?sessionId=${encodeURIComponent(sessionId)}`),
  setCalling: (sessionId: string, enabled: boolean, showCallButton: boolean) =>
    request<{ ok: boolean }>('/wa-business/calls/settings', {
      method: 'PUT',
      body: JSON.stringify({ sessionId, enabled, showCallButton }),
    }),
  askPermission: (sessionId: string, phone: string, text: string) =>
    request<{ ok: boolean }>('/wa-business/calls/permission', {
      method: 'POST',
      body: JSON.stringify({ sessionId, phone, text }),
    }),
  invoices: () => request<{ invoices: InvoiceRow[]; seller: SellerDetails | null }>('/wa-business/invoices'),
  createInvoice: (body: NewInvoice) =>
    request<InvoiceRow>('/wa-business/invoices', { method: 'POST', body: JSON.stringify(body) }),
  sendInvoice: (id: string) => request<InvoiceRow>(`/wa-business/invoices/${id}/send`, { method: 'POST' }),
  invoicePdf: (id: string) => requestBlob(`/wa-business/invoices/${id}/pdf`),
};

// ── Username lookup (tools/sherlock) ──────────────────────────────────────────

export type UsernameLookupScope = 'priority' | 'all' | 'secondary';

export interface UsernameLookupRow {
  tier: 1 | 2;
  site: string;
  display: string;
  /** Claimed, Available, Unknown, WAF, Illegal or Manual */
  status: string;
  url: string;
  note: string;
  httpStatus: string;
}

export interface UsernameLookupResult {
  username: string;
  scope: UsernameLookupScope;
  checkedAt: string;
  results: UsernameLookupRow[];
}

export const usernameLookupApi = {
  lookup: (username: string, scope: UsernameLookupScope) =>
    request<UsernameLookupResult>('/username-lookup', { method: 'POST', body: JSON.stringify({ username, scope }) }),
};

// ── Old chats (imported WhatsApp phone-app exports) ───────────────────────────

export interface ChatArchive {
  id: string;
  chatName: string;
  phone: string | null;
  myName: string | null;
  fileName: string;
  messageCount: number;
  firstAt: string | null;
  lastAt: string | null;
  authors: string[];
  createdAt: string;
  /** Set when one Excel file made several chats. */
  importedChats?: number;
}

export interface ChatArchiveMessage {
  seq: number;
  sentAt: string | null;
  author: string | null;
  body: string;
  mediaName: string | null;
  isSystem: boolean;
}

export const chatArchiveApi = {
  upload: (file: File, onProgress?: (percent: number) => void) => {
    const form = new FormData();
    form.append('file', file);
    return uploadWithProgress<ChatArchive>('/chat-archives', form, onProgress);
  },
  list: (search = '', offset = 0) => {
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    if (offset > 0) params.set('offset', String(offset));
    const qs = params.toString();
    return request<{ items: ChatArchive[]; total: number }>(`/chat-archives${qs ? `?${qs}` : ''}`);
  },
  messages: (id: string, beforeSeq?: number) => {
    const qs = beforeSeq !== undefined ? `?beforeSeq=${beforeSeq}` : '';
    return request<{ messages: ChatArchiveMessage[]; olderFrom: number | null }>(
      `/chat-archives/${encodeURIComponent(id)}/messages${qs}`,
    );
  },
  update: (id: string, body: { myName?: string | null; phone?: string | null }) =>
    request<ChatArchive>(`/chat-archives/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  remove: (id: string) => request<void>(`/chat-archives/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

// ── Seller Hub (marketplaces and applications) ────────────────────────────────

export const sellerHubApi = {
  platforms: () => request<{ items: SellerPlatform[] }>('/seller-hub/platforms'),
  createPlatform: (body: SavePlatform & { id: string }) =>
    request<SellerPlatform>('/seller-hub/platforms', { method: 'POST', body: JSON.stringify(body) }),
  updatePlatform: (id: string, body: SavePlatform) =>
    request<SellerPlatform>(`/seller-hub/platforms/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  channels: () => request<{ items: SellerChannel[] }>('/seller-hub/channels'),
  saveChannel: (platformId: string, body: SaveChannel) =>
    request<SellerChannel>(`/seller-hub/channels/${encodeURIComponent(platformId)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  profile: () => request<SellerProfile>('/seller-hub/profile'),
  saveProfile: (body: SaveSellerProfile) =>
    request<SellerProfile>('/seller-hub/profile', { method: 'PUT', body: JSON.stringify(body) }),
  documents: () => request<SellerDocumentList>('/seller-hub/documents'),
  createDocument: (body: SaveSellerDocument) =>
    request<SellerDocument>('/seller-hub/documents', { method: 'POST', body: JSON.stringify(body) }),
  updateDocument: (id: string, body: SaveSellerDocument) =>
    request<SellerDocument>(`/seller-hub/documents/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteDocument: (id: string) =>
    request<void>(`/seller-hub/documents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  uploadDocument: (id: string, file: File, onProgress?: (percent: number) => void) => {
    const form = new FormData();
    form.append('file', file, 'document'); // not the name on the person's computer: it can hold personal details
    return uploadWithProgress<SellerDocument>(`/seller-hub/documents/${encodeURIComponent(id)}/file`, form, onProgress);
  },
  documentFile: (id: string) => requestBlob(`/seller-hub/documents/${encodeURIComponent(id)}/file`),
  readiness: () => request<{ items: PlatformReadiness[] }>('/seller-hub/readiness'),
};
