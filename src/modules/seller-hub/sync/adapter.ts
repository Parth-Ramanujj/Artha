import type { IncomingOrder } from '../orders/incoming-order';
import type { Capability } from '../seller-platforms';

/**
 * invalid: the marketplace refuses this value, so sending it again does not help.
 * temporary: busy, down or no answer. access: the keys or the login do not work.
 */
export type AdapterErrorKind = 'invalid' | 'temporary' | 'access';

/** The message is shown to the seller: a plain sentence without keys, tokens or a buyer's details. */
export class AdapterError extends Error {
  constructor(
    message: string,
    readonly kind: AdapterErrorKind,
  ) {
    super(message);
  }

  get retryable(): boolean {
    return this.kind !== 'invalid';
  }
}

/** One thing the seller fills in for a connection. */
export interface AdapterField {
  key: string;
  label: string;
  help?: string;
  optional?: boolean;
  /** Choose one of these; left out: free text. */
  options?: { value: string; label: string }[];
}

export interface AdapterCall {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH';
  url: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  json?: unknown;
  form?: Record<string, string>;
  /** A call for a token: every refusal means that the keys are wrong. */
  login?: boolean;
}

/** What an adapter may use of one connection. */
export interface AdapterContext {
  connectionId: string;
  config: Record<string, string>;
  secrets: Record<string, string>;
  /** The only way out: fixed hosts, a time limit, a pause between calls, and a line in the call log. */
  request<T>(call: AdapterCall): Promise<T>;
  /** The access token, asked again only when the last one ended or was refused. */
  token(get: () => Promise<{ value: string; expiresInS: number }>): Promise<string>;
  /** Keeps new values next to the old ones, encrypted. */
  saveSecrets(changes: Record<string, string>): Promise<void>;
  /** SKUs of the business with a price, always the same ones; for the practice orders. */
  someSkus(count: number): Promise<{ sku: string; name: string; pricePaise: number }[]>;
}

/** What Artha knows about the SKU on this marketplace. */
export interface AdapterListing {
  /** ASIN, FSN, Etsy listing id. */
  channelListingId: string | null;
  /** Artha set it to 0 before. */
  paused: boolean;
}

/** Talks to one marketplace. It keeps nothing itself: everything about a connection comes in with the context. */
export interface SellerAdapter {
  id: string;
  label: string;
  /** The marketplaces it works for; null: any. */
  platformIds: string[] | null;
  /** Built from the marketplace's documentation, and not yet tried with a real account. */
  unproven: boolean;
  docsUrl: string | null;
  howToGetAccess: string;
  configFields: AdapterField[];
  secretFields: AdapterField[];
  capabilities: Capability[];
  /** The seller also logs in at the marketplace (OAuth with PKCE); what comes back is kept as `refreshToken`. */
  login?: {
    url(ctx: AdapterContext, start: { state: string; challenge: string; redirectUri: string }): string;
    finish(
      ctx: AdapterContext,
      answer: { code: string; verifier: string; redirectUri: string },
    ): Promise<Record<string, string>>;
  };
  healthCheck(ctx: AdapterContext): Promise<void>;
  updateStock(ctx: AdapterContext, sku: string, qty: number, listing: AdapterListing): Promise<void>;
  updatePrice(
    ctx: AdapterContext,
    sku: string,
    pricePaise: number,
    mrpPaise: number | null,
    listing: AdapterListing,
  ): Promise<void>;
  /** Orders that are new or changed after `since`; `until`: everything before this moment was read. */
  pullOrders(ctx: AdapterContext, since: Date): Promise<{ orders: IncomingOrder[]; until: Date }>;
}

export const DAY_MS = 24 * 60 * 60_000;
/** A marketplace that has more pages than this for one day is refused, not half read. */
export const MAX_PAGES = 20;
export const tooManyOrders = () =>
  new AdapterError('There are too many orders to read at once. Bring them in with an order file.', 'invalid');
