/** Connections to marketplaces, as the API answers them (src/modules/seller-hub/sync). */
export interface AdapterField {
  key: string;
  label: string;
  help?: string;
  optional?: boolean;
  options?: { value: string; label: string }[];
}

/** A kind of connection this server has. */
export interface Adapter {
  id: string;
  label: string;
  /** null: works for any marketplace. */
  platformIds: string[] | null;
  /** Never tried with a real account. */
  unproven: boolean;
  docsUrl: string | null;
  howToGetAccess: string;
  configFields: AdapterField[];
  secretFields: AdapterField[];
  /** The address to enter at the marketplace; null: it needs no login there. */
  loginRedirectUri: string | null;
}

export type ConnectionStatus = 'new' | 'ok' | 'error' | 'off';

export interface Connection {
  id: string;
  platformId: string;
  adapter: string;
  label: string;
  config: Record<string, string>;
  /** Which secrets are saved; what is in them never comes back. */
  secretsSet: string[];
  needsLogin: boolean;
  buffer: number;
  status: ConnectionStatus;
  lastError: string | null;
  lastCheckAt: string | null;
  lastSyncAt: string | null;
}

export interface SaveConnection {
  label?: string;
  config?: Record<string, string>;
  secrets?: Record<string, string>;
  buffer?: number;
  isOn?: boolean;
}

export type JobType = 'push_stock' | 'push_price' | 'pull_orders';
export type JobStatus = 'queued' | 'running' | 'done' | 'dead' | 'cancelled';

export interface Job {
  id: string;
  connectionId: string;
  type: JobType;
  status: JobStatus;
  payload: { sku?: string; qty?: number; pricePaise?: number; orders?: number };
  attempts: number;
  maxAttempts: number;
  nextRunAt: string | null;
  lastError: string | null;
  finishedAt: string | null;
}

export interface Call {
  id: string;
  connectionId: string;
  method: string;
  url: string;
  /** null: no answer. */
  status: number | null;
  durationMs: number;
  requestId: string | null;
  createdAt: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface RunResult {
  done: number;
  failed: number;
  waiting: number;
}
