import { META_VERSION } from './meta-version';

/** "Business Login for Instagram": the user signs in on instagram.com, no Facebook Page or token pasting needed. */
export const INSTAGRAM_SCOPES = [
  'instagram_business_basic',
  'instagram_business_manage_messages',
  'instagram_business_manage_comments',
  'instagram_business_content_publish',
  'instagram_business_manage_insights',
].join(',');

export interface InstagramApp {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function instagramAuthorizeUrl(app: InstagramApp, state: string): string {
  const url = new URL('https://www.instagram.com/oauth/authorize');
  url.searchParams.set('client_id', app.clientId);
  url.searchParams.set('redirect_uri', app.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', INSTAGRAM_SCOPES);
  url.searchParams.set('state', state);
  return url.toString();
}

const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

async function json(res: Response): Promise<Record<string, unknown>> {
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const err = data.error as { message?: string } | string | undefined;
  const message =
    (typeof err === 'object' && err?.message) || str(data.error_message) || (typeof err === 'string' && err);
  if (!res.ok || message) throw new Error(message || `HTTP ${res.status}`);
  return data;
}

/** Code → short-lived token → 60-day token. Returns the Instagram professional account id used by webhooks. */
export async function instagramExchangeCode(
  app: InstagramApp,
  code: string,
): Promise<{ accessToken: string; userId: string; expiresAt: Date }> {
  const short = await json(
    await fetch('https://api.instagram.com/oauth/access_token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: app.clientId,
        client_secret: app.clientSecret,
        grant_type: 'authorization_code',
        redirect_uri: app.redirectUri,
        code,
      }),
      signal: AbortSignal.timeout(20_000),
    }),
  );
  // Meta has returned both `{access_token}` and `{data: [{access_token}]}` shapes.
  const first = (Array.isArray(short.data) ? short.data[0] : short) as Record<string, unknown>;
  const shortToken = str(first?.access_token);
  if (!shortToken) throw new Error('Instagram did not return an access token');

  const qs = new URLSearchParams({
    grant_type: 'ig_exchange_token',
    client_secret: app.clientSecret,
    access_token: shortToken,
  });
  const long = await json(
    await fetch(`https://graph.instagram.com/access_token?${qs.toString()}`, { signal: AbortSignal.timeout(20_000) }),
  );
  const accessToken = str(long.access_token);
  if (!accessToken) throw new Error('Instagram did not return a long-lived token');

  const meQs = new URLSearchParams({ fields: 'user_id,username', access_token: accessToken });
  const me = await json(
    await fetch(`https://graph.instagram.com/${META_VERSION}/me?${meQs.toString()}`, {
      signal: AbortSignal.timeout(20_000),
    }),
  );
  const userId = str(me.user_id) || str(first?.user_id);
  if (!userId) throw new Error('Instagram did not return the account id');
  return { accessToken, userId, expiresAt: new Date(Date.now() + Number(long.expires_in ?? 5_184_000) * 1000) };
}

/** Swaps a long-lived Instagram token (at least 24 hours old, not expired) for a fresh 60-day one. */
export async function instagramRefreshToken(accessToken: string): Promise<{ accessToken: string; expiresAt: Date }> {
  const qs = new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: accessToken });
  const res = await json(
    await fetch(`https://graph.instagram.com/refresh_access_token?${qs.toString()}`, {
      signal: AbortSignal.timeout(20_000),
    }),
  );
  const fresh = str(res.access_token);
  if (!fresh) throw new Error('Instagram did not return a refreshed token');
  return { accessToken: fresh, expiresAt: new Date(Date.now() + Number(res.expires_in ?? 5_184_000) * 1000) };
}
