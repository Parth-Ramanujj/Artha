import { Injectable, Logger } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
import { loadRemoteMediaBuffer } from '../../../common/media/load-remote-media';
import type { SocialMediaType, SocialPlatform } from '../entities/social-automation.entity';
import { avatarData } from './avatar';
import { fitForInstagram } from './instagram-image';
import { BusyError, isUnclear, UnclearError } from './publish-errors';
import { META_VERSION } from './meta-version';

export interface MetaPublishResult {
  remotePostId: string;
  permalink?: string;
  success: boolean;
  error?: string;
  /** Nothing went out and a later try may work. */
  retryable?: boolean;
  /** Meta never answered the publish call: the post may be live. */
  unclear?: boolean;
}

export interface MetaReplyResult {
  replyId: string;
  success: boolean;
  error?: string;
}

export type GraphResponse = Record<string, unknown> & { id?: string; error?: { message?: string; code?: number } };

const GRAPH = `https://graph.facebook.com/${META_VERSION}`;
const IG_GRAPH = `https://graph.instagram.com/${META_VERSION}`;
/** Tokens from "Business Login for Instagram" start with IG and only work on graph.instagram.com. */
export const isInstagramLoginToken = (token: string): boolean => token.startsWith('IG');
const REQUEST_TIMEOUT_MS = 20_000;
// Reels containers transcode before they can be published; Meta suggests polling status_code.
const VIDEO_POLL_MS = 5_000;
const VIDEO_POLL_ATTEMPTS = 36; // ~3 minutes
// Meta fetches the photo while creating the container, within seconds; 15 minutes covers retries.
const FITTED_IMAGE_TTL_MS = 15 * 60_000;

// Error codes Meta uses for throttling: the call was refused, so it is safe to send again.
const THROTTLE_CODES = new Set([4, 17, 32, 613, 80002]);
const MAX_ATTEMPTS = 4;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
/** Above this share of Meta's quota we slow down before Meta starts refusing calls. */
const USAGE_SLOWDOWN_PCT = 75;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Exponential backoff with full jitter: random wait in [0, base * 2^attempt], capped. */
export const backoffMs = (attempt: number, random = Math.random()): number =>
  Math.round(random * Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** attempt));

/**
 * Highest usage % in Meta's X-App-Usage / X-Business-Use-Case-Usage headers, plus Meta's own "wait this long"
 * (estimated_time_to_regain_access, minutes) when it gives one.
 */
export function readUsage(headers: { get(name: string): string | null }): { pct: number; regainMs: number } {
  let pct = 0;
  let regainMs = 0;
  const take = (row: unknown) => {
    if (!row || typeof row !== 'object') return;
    const r = row as Record<string, unknown>;
    for (const k of ['call_count', 'total_cputime', 'total_time']) pct = Math.max(pct, Number(r[k]) || 0);
    regainMs = Math.max(regainMs, (Number(r.estimated_time_to_regain_access) || 0) * 60_000);
  };
  for (const name of ['x-app-usage', 'x-business-use-case-usage']) {
    try {
      const parsed: unknown = JSON.parse(headers.get(name) || 'null');
      if (name === 'x-app-usage') take(parsed);
      else if (parsed && typeof parsed === 'object')
        for (const rows of Object.values(parsed)) [rows].flat().forEach(take);
    } catch {
      // A malformed header is not worth failing the call over.
    }
  }
  return { pct, regainMs };
}

export const FACEBOOK_LOGIN_ONLY =
  'Meta offers this only for accounts connected with Facebook Login (through a Facebook Page), not Instagram Login';

export interface PublicAccount {
  username: string;
  name?: string;
  followersCount: number | null;
  mediaCount: number | null;
  posts: { likes: number | null; comments: number | null; timestamp: string; mediaType?: string; permalink?: string }[];
}

/** One public post of a Business/Creator account, as Business Discovery returns it. */
export interface DiscoveredPost {
  id: string;
  caption: string | null;
  mediaType: string | null;
  mediaProductType: string | null;
  /** Left out by Meta for some media (for example copyrighted music); then only the permalink works. */
  mediaUrl: string | null;
  permalink: string | null;
  timestamp: string | null;
  likeCount: number | null;
  commentsCount: number | null;
  /** The images or videos of a carousel post. */
  children: { id: string; mediaType: string | null; mediaUrl: string | null }[];
}

export interface DiscoveredAccount {
  username: string;
  name: string | null;
  biography: string | null;
  website: string | null;
  profilePictureUrl: string | null;
  followersCount: number | null;
  followsCount: number | null;
  mediaCount: number | null;
  posts: DiscoveredPost[];
  /** False when the max was reached before the last post. */
  complete: boolean;
}

/** Meta's page size on the media edge; also the hard cap on posts in one lookup (each page is one Graph call). */
const DISCOVERY_PAGE = 50;
export const DISCOVERY_MAX_POSTS = 1000;

export interface HashtagPost {
  likes: number | null;
  comments: number | null;
  caption?: string;
  mediaType?: string;
  permalink?: string;
  timestamp?: string;
}

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const text = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

@Injectable()
export class MetaGraphService {
  private readonly logger = new Logger(MetaGraphService.name);
  // shortcut: in-memory, so it assumes one API instance; use shared storage if the API is scaled out.
  private readonly hostedMedia = new Map<string, { data: Buffer; mimetype: string; expires: number }>();
  /** Until when calls with a token wait, after Meta reported high usage. Keyed by a token hash, never the token. */
  private readonly slowUntil = new Map<string, number>();

  /** Calls the Graph API and throws with Meta's own error message on failure. */
  private async graph(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    accessToken: string,
    params: Record<string, string> = {},
    jsonBody?: unknown,
  ): Promise<GraphResponse> {
    const igHost = isInstagramLoginToken(accessToken);
    const qs = new URLSearchParams({ ...params, access_token: accessToken });
    // appsecret_proof is documented for graph.facebook.com only; Instagram Login tokens go without it.
    const secret = process.env.META_APP_SECRET?.trim();
    if (secret && !igHost) qs.set('appsecret_proof', createHmac('sha256', secret).update(accessToken).digest('hex'));
    const tokenKey = createHmac('sha256', 'usage').update(accessToken).digest('hex').slice(0, 16);

    let res: Response;
    let data: GraphResponse;
    for (let attempt = 0; ; attempt++) {
      const wait = (this.slowUntil.get(tokenKey) ?? 0) - Date.now();
      if (wait > BACKOFF_MAX_MS) {
        throw new BusyError(`Meta rate limit: paused for ${Math.ceil(wait / 60_000)} more minute(s), try again later`);
      }
      if (wait > 0) await sleep(wait);
      res = await fetch(`${igHost ? IG_GRAPH : GRAPH}/${path}?${qs.toString()}`, {
        method,
        headers: jsonBody ? { 'Content-Type': 'application/json' } : undefined,
        body: jsonBody ? JSON.stringify(jsonBody) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }).catch((err: unknown) => {
        throw new UnclearError(`Meta did not answer: ${errMsg(err)}`);
      });
      data = (await res.json().catch(() => ({}))) as GraphResponse;

      // A token from another Meta app fails the proof; it is still valid without one, so send it plain.
      if (qs.has('appsecret_proof') && /appsecret_proof/i.test(data.error?.message ?? '')) {
        this.logger.warn(
          'This token belongs to a different Meta app than META_APP_SECRET; calling without appsecret_proof',
        );
        qs.delete('appsecret_proof');
        continue;
      }

      const usage = readUsage(res.headers ?? { get: () => null });
      if (usage.pct > USAGE_SLOWDOWN_PCT) {
        // The nearer to 100%, the longer the pause; Meta's own estimate wins when it gives one.
        const pause = usage.regainMs || Math.round(((usage.pct - USAGE_SLOWDOWN_PCT) / 25) * 60_000);
        this.slowUntil.set(tokenKey, Date.now() + pause);
        this.logger.warn(`Meta usage at ${usage.pct}%: slowing calls for ${Math.round(pause / 1000)}s`);
      }

      const throttled = res.status === 429 || THROTTLE_CODES.has(data.error?.code ?? -1);
      // A 5xx POST may have gone through (a DM sent, a post published): only reads are retried on 5xx.
      const retry = throttled || (res.status >= 500 && method === 'GET');
      if (!retry || attempt + 1 >= MAX_ATTEMPTS) break;
      const delay = backoffMs(attempt + 1);
      this.logger.warn(`Meta ${res.status} (code ${data.error?.code ?? '-'}) on ${method}; retrying in ${delay}ms`);
      await sleep(delay);
    }
    if (!res.ok || data.error) {
      const code = data.error?.code;
      let message = data.error?.message || `HTTP ${res.status}`;
      if (code === 200 || code === 10) {
        message +=
          ' — the access token is missing a permission (pages_manage_posts, instagram_content_publish, instagram_manage_comments or pages_manage_engagement).';
      }
      if (res.status === 429 || THROTTLE_CODES.has(code ?? -1)) throw new BusyError(message);
      throw res.status >= 500 ? new UnclearError(message) : new Error(message);
    }
    return data;
  }

  /** Read-only Graph call (analytics, insights); same retries, backoff and appsecret_proof as every call. */
  read(path: string, accessToken: string, params: Record<string, string> = {}): Promise<GraphResponse> {
    return this.graph('GET', path, accessToken, params);
  }

  /**
   * Checks the token can read the account and returns its display name. For a Facebook Page the
   * response also carries the Page access token when the given token is a User token.
   */
  async verifyAccountToken(
    platform: SocialPlatform,
    accountId: string,
    accessToken: string,
  ): Promise<{ valid: boolean; name?: string; pageAccessToken?: string; profilePictureUrl?: string; error?: string }> {
    if (this.isTestToken(accessToken)) return { valid: true, name: `${platform} demo account` };
    try {
      const fields =
        platform === 'facebook'
          ? 'id,name,access_token,picture{url}'
          : platform === 'instagram'
            ? 'id,username,name,profile_picture_url'
            : 'id,username,name';
      const data = await this.graph('GET', encodeURIComponent(accountId), accessToken, { fields });
      const name = text(data.name) || text(data.username) || accountId;
      const pageAccessToken = typeof data.access_token === 'string' ? data.access_token : undefined;
      // Instagram returns profile_picture_url; Facebook returns picture.data.url
      const profilePictureUrl = await avatarData(
        text(data.profile_picture_url) ||
          text((data.picture as Record<string, Record<string, unknown>>)?.data?.url) ||
          undefined,
      );
      return { valid: true, name, pageAccessToken, profilePictureUrl };
    } catch (err) {
      this.logger.warn(`Meta token check failed for ${platform} account ${accountId}: ${errMsg(err)}`);
      return { valid: false, error: errMsg(err) };
    }
  }

  /**
   * Full connect: checks the token, swaps a User token for the Page token (publishing, comment
   * replies and DMs all need the Page token), then subscribes the Page to this Meta app. Without
   * that subscription Meta sends no comment webhooks, for the Page or its linked Instagram account.
   */
  async connectAccount(
    platform: SocialPlatform,
    accountId: string,
    accessToken: string,
    pageId: string | null,
  ): Promise<{
    valid: boolean;
    name?: string;
    pageAccessToken?: string;
    profilePictureUrl?: string;
    error?: string;
    webhookError?: string;
    /** Comments work but DMs won't arrive (usually a token without pages_messaging). */
    messagesError?: string;
  }> {
    const check = await this.verifyAccountToken(platform, accountId, accessToken);
    if (!check.valid || !pageId || this.isTestToken(accessToken)) return check;

    if (isInstagramLoginToken(accessToken)) {
      // No Page here: the Instagram account itself subscribes to comment and DM webhooks.
      try {
        await this.graph('POST', 'me/subscribed_apps', accessToken, { subscribed_fields: 'comments,messages' });
        return check;
      } catch (err) {
        this.logger.warn(`Subscribing Instagram ${accountId} to webhooks failed: ${errMsg(err)}`);
        return { ...check, webhookError: errMsg(err) };
      }
    }

    let pageToken = check.pageAccessToken;
    if (!pageToken && platform === 'instagram') {
      try {
        const page = await this.graph('GET', encodeURIComponent(pageId), accessToken, { fields: 'access_token' });
        pageToken = typeof page.access_token === 'string' ? page.access_token : undefined;
      } catch {
        // Already a Page token (or no Page role): keep the token as given.
      }
    }

    try {
      // `feed` brings comments (the Instagram ones ride on the same Page subscription); `messages` brings
      // DMs and Messenger chats to the inbox. A token without pages_messaging can't add `messages`, so
      // fall back to `feed` alone rather than losing comments too.
      const token = pageToken || accessToken;
      const subscribe = (fields: string) =>
        this.graph('POST', `${encodeURIComponent(pageId)}/subscribed_apps`, token, { subscribed_fields: fields });
      let messagesError: string | undefined;
      await subscribe('feed,messages').catch(async (err: unknown) => {
        messagesError = errMsg(err);
        this.logger.warn(`Subscribing Page ${pageId} to messages failed, comments only: ${messagesError}`);
        await subscribe('feed');
      });
      return { ...check, pageAccessToken: pageToken, messagesError };
    } catch (err) {
      this.logger.warn(`Subscribing Page ${pageId} to webhooks failed: ${errMsg(err)}`);
      return { ...check, pageAccessToken: pageToken, webhookError: errMsg(err) };
    }
  }

  async publishToInstagram(
    igUserId: string,
    accessToken: string,
    mediaUrl: string,
    caption: string,
    mediaType: SocialMediaType = 'IMAGE',
    opts: {
      story?: boolean;
      altText?: string | null;
      onContainer?: (containerId: string) => Promise<unknown>;
    } = {},
  ): Promise<MetaPublishResult> {
    if (this.isTestToken(accessToken)) {
      const id = `mock_ig_${Date.now()}`;
      return { remotePostId: id, permalink: `https://www.instagram.com/p/${id}/`, success: true };
    }
    let publishing: string | undefined;
    try {
      const user = encodeURIComponent(igUserId);
      const full = await this.publishingLimitReached(user, accessToken);
      if (full) return { remotePostId: '', success: false, error: full };
      if (mediaType !== 'VIDEO') mediaUrl = await this.fittedImageUrl(mediaUrl);
      const video = mediaType === 'VIDEO';
      // Stories take no caption and no alt text; alt_text is for feed images only (Meta, March 2025).
      const params: Record<string, string> = opts.story
        ? { media_type: 'STORIES', [video ? 'video_url' : 'image_url']: mediaUrl }
        : video
          ? { caption, media_type: 'REELS', video_url: mediaUrl }
          : { caption, image_url: mediaUrl, ...(opts.altText ? { alt_text: opts.altText.slice(0, 1000) } : {}) };
      const container = await this.graph('POST', `${user}/media`, accessToken, params);
      if (!container.id) throw new Error('Meta did not return a media container id');

      await opts.onContainer?.(container.id);
      if (mediaType === 'VIDEO') await this.waitForContainer(container.id, accessToken);

      publishing = container.id;
      const published = await this.graph('POST', `${user}/media_publish`, accessToken, { creation_id: container.id });
      if (!published.id) throw new UnclearError('Meta did not return the published media id');

      let permalink: string | undefined;
      try {
        const info = await this.graph('GET', encodeURIComponent(published.id), accessToken, { fields: 'permalink' });
        permalink = typeof info.permalink === 'string' ? info.permalink : undefined;
      } catch {
        // The post is live; a missing permalink is cosmetic.
      }
      return { remotePostId: published.id, permalink, success: true };
    } catch (err) {
      this.logger.error(`Instagram publish failed: ${errMsg(err)}`);
      const failed = { remotePostId: '', success: false, error: errMsg(err) };
      if (err instanceof BusyError) return { ...failed, retryable: true };
      if (!isUnclear(err)) return failed;
      if (!publishing) return { ...failed, retryable: true };
      const state = await this.containerState(publishing, accessToken);
      return state === 'published' ? { remotePostId: '', success: true } : { ...failed, unclear: true };
    }
  }

  /** Asks Instagram whether prepared media went live. 'waiting' = it did not (yet). */
  async containerState(containerId: string, accessToken: string): Promise<'published' | 'waiting' | 'unknown'> {
    try {
      const info = await this.graph('GET', encodeURIComponent(containerId), accessToken, { fields: 'status_code' });
      if (info.status_code === 'PUBLISHED') return 'published';
      return text(info.status_code) ? 'waiting' : 'unknown';
    } catch (err) {
      this.logger.warn(`Could not check Instagram media ${containerId}: ${errMsg(err)}`);
      return 'unknown';
    }
  }

  /**
   * Instagram allows a set number of API-published posts per rolling 24 hours (Meta's pages say 100 or 50, so
   * the number comes from Meta itself). Returns why not to publish, or null; if the check fails, Meta decides.
   */
  private async publishingLimitReached(user: string, accessToken: string): Promise<string | null> {
    try {
      const res = await this.graph('GET', `${user}/content_publishing_limit`, accessToken, {
        fields: 'quota_usage,config',
      });
      const row = (Array.isArray(res.data) ? res.data[0] : undefined) as
        { quota_usage?: number; config?: { quota_total?: number } } | undefined;
      const used = row?.quota_usage;
      const total = row?.config?.quota_total;
      return typeof used === 'number' && typeof total === 'number' && used >= total
        ? `Instagram's limit of ${total} posts a day through the API is used up; it frees up over the next 24 hours`
        : null;
    } catch (err) {
      this.logger.warn(`Could not read the Instagram publishing limit: ${errMsg(err)}`);
      return null;
    }
  }

  /** A file for Meta to fetch, served from memory by SocialWebhookController (GET media/:id). */
  getHostedMedia(id: string): { data: Buffer; mimetype: string } | undefined {
    const hit = this.hostedMedia.get(id);
    return hit && hit.expires > Date.now() ? hit : undefined;
  }

  /** Public https URL for a file Meta downloads (photo for a post, attachment for a DM); null without BASE_URL. */
  hostMedia(data: Buffer, mimetype: string, extension: string): string | null {
    const base = (process.env.BASE_URL || '').trim().replace(/\/+$/, '');
    if (!/^https:\/\//i.test(base)) return null;
    const now = Date.now();
    for (const [key, v] of this.hostedMedia) if (v.expires <= now) this.hostedMedia.delete(key);
    const id = randomUUID();
    this.hostedMedia.set(id, { data, mimetype, expires: now + FITTED_IMAGE_TTL_MS });
    return `${base}/api/social-automation/webhook/media/${id}.${extension.replace(/[^a-z0-9]/gi, '') || 'bin'}`;
  }

  /**
   * Re-encodes the photo so Instagram accepts it (JPEG, allowed size and aspect ratio) and returns a public
   * URL for it. Falls back to the original URL when the server has no public BASE_URL or the photo
   * can't be read, so Meta reports its own error instead.
   */
  private async fittedImageUrl(mediaUrl: string): Promise<string> {
    if (!/^https:\/\//i.test((process.env.BASE_URL || '').trim())) return mediaUrl;
    try {
      const { data } = await loadRemoteMediaBuffer(mediaUrl);
      return this.hostMedia(await fitForInstagram(data), 'image/jpeg', 'jpg') ?? mediaUrl;
    } catch (err) {
      this.logger.warn(`Could not prepare the photo for Instagram, sending it as is: ${errMsg(err)}`);
      return mediaUrl;
    }
  }

  private async waitForContainer(containerId: string, accessToken: string): Promise<void> {
    for (let i = 0; i < VIDEO_POLL_ATTEMPTS; i++) {
      const info = await this.graph('GET', encodeURIComponent(containerId), accessToken, { fields: 'status_code' });
      if (info.status_code === 'FINISHED') return;
      if (info.status_code === 'ERROR' || info.status_code === 'EXPIRED') {
        throw new Error(`Instagram could not process the video (status ${String(info.status_code)})`);
      }
      await new Promise(r => setTimeout(r, VIDEO_POLL_MS));
    }
    throw new BusyError('Instagram is still processing the video; try publishing again in a few minutes');
  }

  async publishToFacebook(
    pageId: string,
    accessToken: string,
    mediaUrl: string,
    caption: string,
    mediaType: SocialMediaType = 'IMAGE',
  ): Promise<MetaPublishResult> {
    if (this.isTestToken(accessToken)) {
      const id = `mock_fb_${Date.now()}`;
      return { remotePostId: id, permalink: `https://www.facebook.com/${id}`, success: true };
    }
    try {
      const page = encodeURIComponent(pageId);
      const data =
        mediaType === 'VIDEO'
          ? await this.graph('POST', `${page}/videos`, accessToken, { file_url: mediaUrl, description: caption })
          : await this.graph('POST', `${page}/photos`, accessToken, { url: mediaUrl, message: caption });
      const remotePostId = text(data.post_id) || text(data.id);
      if (!remotePostId) throw new UnclearError('Meta did not return a post id');
      return { remotePostId, permalink: `https://www.facebook.com/${remotePostId}`, success: true };
    } catch (err) {
      this.logger.error(`Facebook publish failed: ${errMsg(err)}`);
      return {
        remotePostId: '',
        success: false,
        error: errMsg(err),
        retryable: err instanceof BusyError,
        unclear: isUnclear(err),
      };
    }
  }

  async replyToComment(
    platform: SocialPlatform,
    commentId: string,
    message: string,
    accessToken: string,
  ): Promise<MetaReplyResult> {
    if (this.isTestToken(accessToken)) return { replyId: `mock_reply_${Date.now()}`, success: true };
    try {
      // Instagram replies live on /replies; Facebook Page comment replies are nested /comments.
      const edge = platform === 'instagram' ? 'replies' : 'comments';
      const data = await this.graph('POST', `${encodeURIComponent(commentId)}/${edge}`, accessToken, { message });
      if (!data.id) throw new Error('Meta did not return a reply id');
      return { replyId: data.id, success: true };
    } catch (err) {
      this.logger.error(`Reply to comment ${commentId} failed: ${errMsg(err)}`);
      return { replyId: '', success: false, error: errMsg(err) };
    }
  }

  /**
   * Ice breakers: up to 4 questions a customer can tap before their first message. Instagram uses
   * platform=instagram on /me/messenger_profile; a Facebook Page sets its Messenger ones the same way.
   */
  async setIceBreakers(
    platform: SocialPlatform,
    questions: string[],
    accessToken: string,
  ): Promise<{ success: boolean; error?: string }> {
    if (this.isTestToken(accessToken)) return { success: true };
    try {
      const params: Record<string, string> = platform === 'instagram' ? { platform: 'instagram' } : {};
      if (questions.length) {
        await this.graph('POST', 'me/messenger_profile', accessToken, params, {
          ...params,
          ice_breakers: [
            {
              locale: 'default',
              call_to_actions: questions
                .slice(0, 4)
                .map(q => ({ question: q.slice(0, 80), payload: q.slice(0, 1000) })),
            },
          ],
        });
      } else {
        await this.graph('DELETE', 'me/messenger_profile', accessToken, params, {
          ...params,
          fields: ['ice_breakers'],
        });
      }
      return { success: true };
    } catch (err) {
      return { success: false, error: errMsg(err) };
    }
  }

  /**
   * Public counts of another Business/Creator account (Business Discovery). Facebook Login only: an
   * Instagram Login token cannot call it. `username` must already be a clean Instagram username.
   */
  async businessDiscovery(igUserId: string, username: string, accessToken: string): Promise<PublicAccount> {
    if (!/^[a-z0-9._]{1,30}$/.test(username)) throw new Error('Not a valid Instagram username');
    if (isInstagramLoginToken(accessToken)) throw new Error(FACEBOOK_LOGIN_ONLY);
    if (this.isTestToken(accessToken)) {
      return { username, followersCount: 1000, mediaCount: 50, posts: [{ likes: 40, comments: 4, timestamp: '' }] };
    }
    const media = 'media.limit(12){like_count,comments_count,timestamp,media_type,permalink}';
    const data = await this.graph('GET', encodeURIComponent(igUserId), accessToken, {
      fields: `business_discovery.username(${username}){username,name,followers_count,media_count,${media}}`,
    });
    const bd = (data.business_discovery ?? {}) as Record<string, unknown>;
    const items = ((bd.media as { data?: unknown[] } | undefined)?.data ?? []) as Record<string, unknown>[];
    const num = (v: unknown) => (typeof v === 'number' ? v : null);
    return {
      username: text(bd.username) || username,
      name: text(bd.name) || undefined,
      followersCount: num(bd.followers_count),
      mediaCount: num(bd.media_count),
      // like_count is left out by Meta when the owner hides likes.
      posts: items.map(m => ({
        likes: num(m.like_count),
        comments: num(m.comments_count),
        timestamp: text(m.timestamp),
        mediaType: text(m.media_type) || undefined,
        permalink: text(m.permalink) || undefined,
      })),
    };
  }

  /**
   * Profile and every public post of another Business/Creator account (Business Discovery), page by page
   * with the media edge's `after` cursor, up to `maxPosts`. Facebook Login only. Personal, private and
   * age-gated accounts are not visible to Meta's API: they come back as an error, never as data.
   */
  async businessDiscoveryPosts(
    igUserId: string,
    username: string,
    accessToken: string,
    maxPosts = DISCOVERY_MAX_POSTS,
  ): Promise<DiscoveredAccount> {
    if (!/^[a-z0-9._]{1,30}$/.test(username)) throw new Error('Not a valid Instagram username');
    if (isInstagramLoginToken(accessToken)) throw new Error(FACEBOOK_LOGIN_ONLY);
    const max = Math.min(Math.max(1, Math.floor(maxPosts) || 1), DISCOVERY_MAX_POSTS);
    if (this.isTestToken(accessToken)) {
      const posts = Array.from({ length: Math.min(3, max) }, (_, i) => ({
        id: `demo${i}`,
        caption: `Demo post ${i + 1} #${username}`,
        mediaType: 'IMAGE',
        mediaProductType: 'FEED',
        mediaUrl: null,
        permalink: null,
        timestamp: '2026-12-01T10:00:00+0000',
        likeCount: 40,
        commentsCount: 4,
        children: [],
      }));
      return {
        username,
        name: `${username} (demo)`,
        biography: null,
        website: null,
        profilePictureUrl: null,
        followersCount: 1000,
        followsCount: 100,
        mediaCount: 3,
        posts,
        complete: true,
      };
    }
    const num = (v: unknown) => (typeof v === 'number' ? v : null);
    const str = (v: unknown) => text(v) || null;
    const postFields =
      'id,caption,media_type,media_product_type,media_url,permalink,timestamp,like_count,comments_count,children{id,media_type,media_url}';
    const posts: DiscoveredPost[] = [];
    let profile: Record<string, unknown> = {};
    let after = '';
    let complete = false;
    for (;;) {
      const limit = Math.min(DISCOVERY_PAGE, max - posts.length);
      // The cursor is Meta's own base64 text; it goes back inside the field expression unchanged.
      const edge = `media.limit(${limit})${after ? `.after(${after})` : ''}{${postFields}}`;
      const data = await this.graph('GET', encodeURIComponent(igUserId), accessToken, {
        fields: `business_discovery.username(${username}){username,name,biography,website,profile_picture_url,followers_count,follows_count,media_count,${edge}}`,
      });
      const bd = (data.business_discovery ?? {}) as Record<string, unknown>;
      if (!after) profile = bd;
      const media = (bd.media ?? {}) as {
        data?: Record<string, unknown>[];
        paging?: { cursors?: { after?: unknown } };
      };
      const items = media.data ?? [];
      for (const m of items) {
        posts.push({
          id: text(m.id),
          caption: str(m.caption),
          mediaType: str(m.media_type),
          mediaProductType: str(m.media_product_type),
          mediaUrl: str(m.media_url),
          permalink: str(m.permalink),
          timestamp: str(m.timestamp),
          // like_count is left out by Meta when the owner hides likes.
          likeCount: num(m.like_count),
          commentsCount: num(m.comments_count),
          children: ((m.children as { data?: Record<string, unknown>[] } | undefined)?.data ?? []).map(c => ({
            id: text(c.id),
            mediaType: str(c.media_type),
            mediaUrl: str(c.media_url),
          })),
        });
      }
      const next = text(media.paging?.cursors?.after);
      if (!items.length || !next || next === after || items.length < limit) {
        complete = true;
        break;
      }
      if (posts.length >= max) break;
      after = next;
    }
    return {
      username: text(profile.username) || username,
      name: str(profile.name),
      biography: str(profile.biography),
      website: str(profile.website),
      profilePictureUrl: str(profile.profile_picture_url),
      followersCount: num(profile.followers_count),
      followsCount: num(profile.follows_count),
      mediaCount: num(profile.media_count),
      posts: posts.slice(0, max), // Meta can answer more than the limit asked for
      complete,
    };
  }

  /**
   * Hashtag Search: the hashtag's id, then its top posts. Facebook Login only, and the app needs Meta's
   * Instagram Public Content Access feature. Each call counts toward 30 hashtags per 7 days (the caller checks).
   */
  async hashtagTopMedia(
    igUserId: string,
    hashtag: string,
    accessToken: string,
    knownId?: string | null,
  ): Promise<{ hashtagId: string; posts: HashtagPost[] }> {
    if (isInstagramLoginToken(accessToken)) throw new Error(FACEBOOK_LOGIN_ONLY);
    if (this.isTestToken(accessToken)) {
      return {
        hashtagId: knownId ?? '17843000000000000',
        posts: [{ likes: 120, comments: 8, caption: `Fresh #${hashtag} #surat`, mediaType: 'IMAGE' }],
      };
    }
    let hashtagId = knownId ?? '';
    if (!hashtagId) {
      const found = await this.graph('GET', 'ig_hashtag_search', accessToken, { user_id: igUserId, q: hashtag });
      hashtagId = text((found.data as { id?: unknown }[] | undefined)?.[0]?.id);
      if (!hashtagId) throw new Error(`Instagram has no hashtag #${hashtag}`);
    }
    const data = await this.graph('GET', `${encodeURIComponent(hashtagId)}/top_media`, accessToken, {
      user_id: igUserId,
      fields: 'id,media_type,like_count,comments_count,caption,permalink,timestamp',
      limit: '50',
    });
    const items = (data.data ?? []) as Record<string, unknown>[];
    const num = (v: unknown) => (typeof v === 'number' ? v : null);
    return {
      hashtagId,
      posts: items.map(m => ({
        likes: num(m.like_count),
        comments: num(m.comments_count),
        caption: text(m.caption) || undefined,
        mediaType: text(m.media_type) || undefined,
        permalink: text(m.permalink) || undefined,
        timestamp: text(m.timestamp) || undefined,
      })),
    };
  }

  /** Hides a comment on the account's own post (it is never deleted); the commenter still sees it. */
  async hideComment(
    platform: SocialPlatform,
    commentId: string,
    accessToken: string,
  ): Promise<{ success: boolean; error?: string }> {
    if (this.isTestToken(accessToken)) return { success: true };
    try {
      // Instagram: hide=true; Facebook Page comments: is_hidden=true (Meta docs).
      const data = await this.graph('POST', encodeURIComponent(commentId), accessToken, {
        [platform === 'instagram' ? 'hide' : 'is_hidden']: 'true',
      });
      if (data.success === false) throw new Error('Meta did not hide the comment');
      return { success: true };
    } catch (err) {
      this.logger.error(`Hiding comment ${commentId} failed: ${errMsg(err)}`);
      return { success: false, error: errMsg(err) };
    }
  }

  /** Private reply: one DM to the commenter, sent from the Page (also used for the linked Instagram account). */
  async sendPrivateReply(
    commentId: string,
    message: string,
    accessToken: string,
    pageId: string,
  ): Promise<{ success: boolean; error?: string }> {
    if (this.isTestToken(accessToken)) return { success: true };
    try {
      await this.graph(
        'POST',
        `${encodeURIComponent(pageId)}/messages`,
        accessToken,
        {},
        {
          recipient: { comment_id: commentId },
          message: { text: message },
        },
      );
      return { success: true };
    } catch (err) {
      this.logger.warn(`Private reply to comment ${commentId} failed: ${errMsg(err)}`);
      return { success: false, error: errMsg(err) };
    }
  }

  /** Sends a DM (Instagram, via the linked Page) or Messenger message from the Page to a customer. */
  async sendMessage(
    pageId: string,
    recipientId: string,
    message: string,
    accessToken: string,
    /** Tap-to-answer buttons under the message (Meta: up to 13, 20 characters each). */
    quickReplies: string[] = [],
  ): Promise<{ success: boolean; messageId?: string; error?: string }> {
    if (this.isTestToken(accessToken)) return { success: true, messageId: `mock_mid_${Date.now()}` };
    try {
      const quick = quickReplies
        .slice(0, 13)
        .map(t => ({ content_type: 'text', title: t.slice(0, 20), payload: t.slice(0, 1000) }));
      const data = await this.graph(
        'POST',
        `${encodeURIComponent(pageId)}/messages`,
        accessToken,
        {},
        {
          recipient: { id: recipientId },
          message: { text: message, ...(quick.length ? { quick_replies: quick } : {}) },
          messaging_type: 'RESPONSE',
        },
      );
      return { success: true, messageId: text(data.message_id) || undefined };
    } catch (err) {
      this.logger.warn(`Sending a message to ${recipientId} failed: ${errMsg(err)}`);
      return { success: false, error: errMsg(err) };
    }
  }

  /** Sends a photo, video, audio or file (by public URL) from the Page to a customer. */
  async sendAttachment(
    pageId: string,
    recipientId: string,
    kind: 'image' | 'video' | 'audio' | 'file',
    url: string,
    accessToken: string,
  ): Promise<{ success: boolean; messageId?: string; error?: string }> {
    if (this.isTestToken(accessToken)) return { success: true, messageId: `mock_mid_${Date.now()}` };
    try {
      const data = await this.graph(
        'POST',
        `${encodeURIComponent(pageId)}/messages`,
        accessToken,
        {},
        {
          recipient: { id: recipientId },
          message: { attachment: { type: kind, payload: { url } } },
          messaging_type: 'RESPONSE',
        },
      );
      return { success: true, messageId: text(data.message_id) || undefined };
    } catch (err) {
      this.logger.warn(`Sending a ${kind} to ${recipientId} failed: ${errMsg(err)}`);
      return { success: false, error: errMsg(err) };
    }
  }

  /** The customer's display name for the inbox; undefined when Meta won't share it. */
  async customerName(platform: SocialPlatform, userId: string, accessToken: string): Promise<string | undefined> {
    if (this.isTestToken(accessToken)) return undefined;
    try {
      const fields = platform === 'instagram' ? 'name,username' : 'name';
      const data = await this.graph('GET', encodeURIComponent(userId), accessToken, { fields });
      return text(data.username) ? `@${text(data.username)}` : text(data.name) || undefined;
    } catch {
      return undefined;
    }
  }

  /** Demo tokens (mock_/test_/demo_) skip Meta entirely, outside production only. */
  isTestToken(token?: string): boolean {
    if (!token || process.env.NODE_ENV === 'production') return false;
    return /^(mock|test|demo)_/i.test(token.trim());
  }
}
