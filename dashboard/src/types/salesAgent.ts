export type SalesChannelName = 'whatsapp' | 'email';
export type ProspectStatus = 'found' | 'new' | 'queued' | 'contacted' | 'replied' | 'lost' | 'opted_out' | 'write_failed';
export type OutboxStatus = 'pending_review' | 'approved' | 'sending' | 'sent' | 'rejected' | 'cancelled' | 'failed';

export interface SalesAgentConfig {
  id: string;
  enabled: boolean;
  requireApproval: boolean;
  sendingPaused: boolean;
  persona: { name: string; company: string; role: string; tone: string; website: string };
  product: {
    name: string;
    description: string;
    pricing: string;
    benefits: string[];
    goal: string;
    bookingUrl: string;
    objectionResponses: Record<string, string>;
  };
  icp: { industries: string[]; titles: string[]; geography: string[] };
  whatsapp: {
    enabled: boolean;
    sessionId: string;
    maxDailySends: number;
    optOutLine: string;
    defaultCountryCode: string;
    template?: { name: string; language: string; params: string[] } | null;
  };
  email: {
    enabled: boolean;
    integrationId: string;
    imapHost: string;
    imapPort: number;
    maxDailySends: number;
    optOutLine: string;
    postalAddress: string;
  };
  schedule: { heartbeatMinutes: number; quietStart: string; quietEnd: string; timezone: string };
  lastCycleAt: string | null;
}

/** An approved Meta template a first message can go out as; `vars` are its blanks. */
export interface SalesTemplateOption {
  name: string;
  language: string;
  body: string;
  vars: string[];
  headerFormat: string;
}

export interface SalesOverview {
  enabled: boolean;
  requireApproval: boolean;
  sendingPaused: boolean;
  lastCycleAt: string | null;
  quietNow: boolean;
  channels: Array<{ name: SalesChannelName; ready: boolean; dailyCap: number }>;
  sentToday: Record<string, number>;
  companies: number;
  prospects: Record<ProspectStatus, number>;
  outbox: Record<'pending_review' | 'approved' | 'sent' | 'failed', number>;
  needsHuman: number;
}

/** Part of a long list, with how many there are in all. */
export interface SalesPage<T> {
  items: T[];
  total: number;
}

export interface ProspectRef {
  name: string;
  companyName: string;
  phone: string;
  email: string;
  status: ProspectStatus;
}

export interface SalesProspect extends ProspectRef {
  id: string;
  title: string;
  channel: SalesChannelName | null;
  notes: string;
  source: string;
  createdAt: string;
}

export interface SalesOutboxItem {
  id: string;
  prospectId: string;
  channel: SalesChannelName;
  kind: 'sequence' | 'reply';
  step: number;
  subject: string;
  body: string;
  status: OutboxStatus;
  sendAt: string;
  sentAt: string | null;
  error: string;
  approvedBy: string;
  /** Set when WhatsApp allows only an approved template here: this one goes out instead of the text ('' = none chosen). */
  template?: string;
  prospect: ProspectRef | null;
}

export interface SalesConversation {
  id: string;
  prospectId: string;
  channel: SalesChannelName;
  thread: Array<{ from: 'agent' | 'prospect'; text: string; at: string }>;
  intent: string;
  stage: string;
  status: 'open' | 'needs_human' | 'closed';
  updatedAt: string;
  prospect: ProspectRef | null;
}

export interface SalesCompany {
  id: string;
  name: string;
  website: string;
  phone: string;
  industry: string;
  location: string;
  signals: Array<{ code: string; detail: string }>;
  profiledAt: string | null;
}

/** One Discover search, as listed in the Searches panel. */
export interface SalesSearch {
  id: string;
  createdAt: string;
  query: string;
  business?: string;
  place?: string;
  radiusKm?: number;
  source?: string;
  found?: number;
  added?: number;
  running?: boolean;
  error?: string;
}

export interface SalesActivity {
  id: string;
  type: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export type DiscoverSource =
  'osm' | 'tomtom' | 'here' | 'google' | 'foursquare' | 'serpapi' | 'apify' | 'web' | 'outscraper' | 'gmaps' | 'all';

export interface DiscoverResult {
  found: number;
  added: number;
  understood: { business: string; nameWords: string[]; place: string; radiusKm: number; source: DiscoverSource };
  sources: DiscoverSourceRun[];
  skippedAreas: string[];
  /** Why the search stopped early. */
  notice?: string;
}

export interface DiscoverSourceRun {
  source: DiscoverSource;
  found: number;
  added: number;
  error?: string;
}

export interface DiscoverJob {
  running: boolean;
  progress: string;
  found: number;
  added: number;
  sources: DiscoverSourceRun[];
  startedAt: string;
  error?: string;
  result?: DiscoverResult;
}

export interface DiscoverInput {
  query: string;
  location?: string;
  radiusKm?: number;
  limit?: number;
  source?: DiscoverSource;
  grid?: boolean;
  cellKm?: number;
  expand?: boolean;
  areas?: string[];
  country?: string;
  places?: Array<{ name: string; lat: number; lng: number; radiusKm: number }>;
}

/** A state, district, taluka/county, or a city/town/village inside the smallest one. */
export interface Region {
  id: string;
  name: string;
  /** 4 = state, 5 = district, 6 = taluka/county…; 99 = city/town/village. */
  level: number;
  lat: number;
  lng: number;
  radiusKm: number;
}

export interface NewProspect {
  name?: string;
  companyName?: string;
  phone?: string;
  email?: string;
  notes?: string;
}

export type WebPlatform = 'web' | 'linkedin' | 'instagram' | 'facebook' | 'x' | 'reddit';

export interface WebHit {
  title: string;
  url: string;
  publishedAt: string;
  snippet: string;
  phones: string[];
  emails: string[];
}
