import { createHmac, randomBytes } from 'node:crypto';
import { UnclearError } from './publish-errors';

const API = 'https://api.x.com';
const TIMEOUT_MS = 20_000;

/** The four values of an X app's "Keys and tokens" page (OAuth 1.0a user context). */
export interface XCredentials {
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessTokenSecret: string;
}

/** RFC 3986 percent-encoding as X requires it: only A-Z a-z 0-9 - . _ ~ stay as they are. */
export const percentEncode = (v: string): string =>
  encodeURIComponent(v).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/**
 * OAuth 1.0a Authorization header. `params` are the query and form-body values being sent. shortcut: a JSON
 * body is not signed (RFC 5849 signs form bodies only); X's own pages do not say so for /2/tweets, so verify
 * against a real account.
 */
export function oauthHeader(
  method: string,
  url: string,
  params: Record<string, string>,
  creds: XCredentials,
  nonce = randomBytes(16).toString('hex'),
  timestamp = String(Math.floor(Date.now() / 1000)),
): string {
  const oauth: Record<string, string> = {
    oauth_consumer_key: creds.apiKey,
    oauth_nonce: nonce,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: timestamp,
    oauth_token: creds.accessToken,
    oauth_version: '1.0',
  };
  const pairs = Object.entries({ ...params, ...oauth })
    .map(([k, v]) => [percentEncode(k), percentEncode(v)] as const)
    .sort(([ak, av], [bk, bv]) => (ak === bk ? (av < bv ? -1 : 1) : ak < bk ? -1 : 1));
  const parameterString = pairs.map(([k, v]) => `${k}=${v}`).join('&');
  const base = [method.toUpperCase(), percentEncode(url), percentEncode(parameterString)].join('&');
  const key = `${percentEncode(creds.apiSecret)}&${percentEncode(creds.accessTokenSecret)}`;
  const signature = createHmac('sha1', key).update(base).digest('base64');
  return (
    'OAuth ' +
    Object.entries({ ...oauth, oauth_signature: signature })
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${percentEncode(k)}="${percentEncode(v)}"`)
      .join(', ')
  );
}

export interface XReply<T> {
  data?: T;
  includes?: { users?: Array<Record<string, unknown>> };
  meta?: { next_token?: string };
  detail?: string;
  title?: string;
  errors?: Array<{ message?: string; detail?: string }>;
}

async function send<T>(
  creds: XCredentials,
  method: 'GET' | 'POST',
  path: string,
  json?: unknown,
  query: Record<string, string> = {},
): Promise<{ res: Response; body: XReply<T> }> {
  const url = `${API}${path}`;
  // Written the way it is signed: URLSearchParams would send a space as "+".
  const search = Object.entries(query)
    .map(([k, v]) => `${percentEncode(k)}=${percentEncode(v)}`)
    .join('&');
  const res = await fetch(search ? `${url}?${search}` : url, {
    method,
    headers: {
      Authorization: oauthHeader(method, url, query, creds),
      ...(json ? { 'Content-Type': 'application/json' } : {}),
    },
    body: json ? JSON.stringify(json) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { res, body: (await res.json().catch(() => ({}))) as XReply<T> };
}

/** A read as X answers it, charged for each record in it. Without anything to show, a 200 has no `data`. */
export const xRead = <T>(creds: XCredentials, path: string, query: Record<string, string>) =>
  send<T>(creds, 'GET', path, undefined, query);

async function call<T>(...args: Parameters<typeof send>): Promise<T> {
  const { res, body } = await send<T>(...args);
  if (!res.ok || !body.data) {
    const message = body.detail || body.errors?.[0]?.message || body.title || `X returned ${res.status}`;
    throw res.ok || res.status >= 500 ? new UnclearError(message) : new Error(message);
  }
  return body.data;
}

/** The account the keys belong to (costs one user read, $0.010 on pay-per-use). */
export const xGetMe = (creds: XCredentials) =>
  call<{ id: string; username: string; profile_image_url?: string }>(creds, 'GET', '/2/users/me', undefined, {
    'user.fields': 'profile_image_url',
  });

/** Posts text (a standard post costs $0.015, one with a URL $0.200); returns the post id. */
export async function xCreatePost(creds: XCredentials, text: string): Promise<string> {
  return (await call<{ id: string }>(creds, 'POST', '/2/tweets', { text })).id;
}
