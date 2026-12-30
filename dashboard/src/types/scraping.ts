import type { ProfileLineResult } from './profile';

export type ScrapeKind =
  'scrape' | 'crawl' | 'batch' | 'search' | 'map' | 'agent' | 'research' | 'table' | 'auto' | 'profile';
export type ScrapeStatus = 'running' | 'done' | 'failed' | 'stopped' | 'interrupted';
export type EngineChoice = 'auto' | 'http' | 'browser' | 'reader';
export type ProxyChoice = 'auto' | 'always' | 'never';

export interface ScrapeField {
  name: string;
  selector: string;
  attr?: string;
  all?: boolean;
  similar?: boolean;
}

export type PageAction =
  | { type: 'click'; selector: string }
  | { type: 'type'; selector: string; text: string }
  | { type: 'press'; key: string }
  | { type: 'wait'; ms: number }
  | { type: 'scroll' };

/** How each page is fetched and what is read from it (same for one page, a crawl, a list or a search). */
export interface PageOptions {
  onlyMainContent?: boolean;
  engine?: EngineChoice;
  proxy?: ProxyChoice;
  waitMs?: number;
  scroll?: boolean;
  actions?: PageAction[];
  includeTags?: string[];
  excludeTags?: string[];
  fields?: ScrapeField[];
  extractPrompt?: string;
  extractSchema?: string;
  screenshot?: boolean;
  trackChanges?: boolean;
  maxAgeMinutes?: number;
}

/** What changed in a page's text since it was last read. */
export interface PageChange {
  status: 'new' | 'same' | 'changed';
  added: string[];
  removed: string[];
  since?: string;
}

export interface PageContacts {
  emails: string[];
  phones: string[];
  socials: string[];
}

export interface AgentStep {
  step: number;
  url: string;
  goal: string;
  action: string;
  outcome: string;
}

export interface ScrapeJob {
  id: string;
  kind: ScrapeKind;
  target: string;
  input: Record<string, unknown>;
  status: ScrapeStatus;
  progress: string;
  found: number;
  done: number;
  failed: number;
  error: string | null;
  createdAt: string;
  /** Map: { urls }. AI browser: { success, answer, data, steps }. Research: { report, sources }. Table: { headers, rows, total, pages }. */
  result?: {
    urls?: string[];
    success?: boolean;
    answer?: string;
    data?: unknown;
    steps?: AgentStep[];
    report?: string;
    sources?: Array<{ url: string; title: string }>;
    headers?: string[];
    rows?: string[][];
    total?: number;
    pages?: number;
    /** Rows left out because an earlier page already had them. */
    repeated?: number;
    /** Why rows may be missing; empty when the list was read to its end. */
    note?: string;
    /** Profiles: what each pasted line became. */
    lines?: ProfileLineResult[];
  } | null;
}

/** A page in a results table (no text). */
export interface PageRow {
  id: string;
  url: string;
  status: number;
  engine: string;
  title: string;
  error: string | null;
  chars: number;
  contacts: PageContacts;
  change?: PageChange['status'];
  fields?: Record<string, string | string[] | null>;
  /** What is wrong with a picked value, by field name. */
  issues?: Record<string, string>;
  extract?: unknown;
}

/** A page in full. */
export interface ScrapedPage extends Omit<PageRow, 'chars' | 'change'> {
  change?: PageChange;
  /** A picture of the page was taken: GET /scraper/pages/:id/screenshot. */
  screenshot?: boolean;
  /** Not fetched now: a copy saved a short while ago. */
  cached?: boolean;
  jobId: string;
  markdown: string;
  metadata?: Record<string, string>;
  links?: Array<{ url: string; text: string }>;
  linkCount?: number;
  images?: string[];
  structured?: unknown[];
  relocated?: string[];
  extractError?: string;
  tried?: string[];
}

export interface MapResult {
  jobId: string;
  total: number;
  urls: string[];
}
