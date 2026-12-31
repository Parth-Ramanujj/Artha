import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { StorageService } from '../../../common/storage/storage.service';
import { IntegrationType } from '../../integrations/entities/integration.entity';
import { GoogleWorkspaceService } from '../../integrations/google/google-workspace.service';
import { IntegrationService } from '../../integrations/integration.service';
import { loadRemoteMediaBuffer } from '../../../common/media/load-remote-media';
import type { SocialAccount, SocialPost } from '../entities/social-automation.entity';
import { STORAGE_MEDIA_PREFIX, quotaDay, readPostOptions, readYoutubeSettings } from '../youtube-studio.helpers';
import type { IncomingComment } from '../social-automation.service';

const MAX_PAGES = 5;
/** Quota costs from the YouTube Data API docs (default project limit: 10,000 units a day). */
export const YT_COST = { read: 1, write: 50, upload: 1600 } as const;
const dailyQuota = () => Number.parseInt(process.env.YOUTUBE_DAILY_QUOTA ?? '', 10) || 10_000;
const LOOKBACK_MS = 60 * 60_000;
// Fetch from slightly before the last poll started so no comment slips between two polls (repeats are logged and skipped).
const OVERLAP_MS = 60_000;

const publishedAt = (item?: Record<string, unknown>): Date | null => {
  const top = (item?.snippet as { topLevelComment?: { snippet?: { publishedAt?: string } } } | undefined)
    ?.topLevelComment;
  const d = new Date(top?.snippet?.publishedAt ?? '');
  return Number.isNaN(d.getTime()) ? null : d;
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/**
 * commentThreads items -> comments worth answering: posted after the account was connected (so connecting
 * never replies to old comments) and not answered yet by anyone (totalReplyCount 0).
 */
export function toIncomingComments(
  items: Array<Record<string, unknown>>,
  channelId: string,
  since: Date,
): IncomingComment[] {
  const out: IncomingComment[] = [];
  for (const item of items) {
    const thread = obj(item.snippet);
    const top = obj(thread.topLevelComment);
    const c = obj(top.snippet);
    const publishedAt = new Date(str(c.publishedAt));
    const text = str(c.textDisplay) || str(c.textOriginal);
    if (!str(top.id) || !text.trim() || Number(thread.totalReplyCount) > 0) continue;
    if (Number.isNaN(publishedAt.getTime()) || publishedAt < since) continue;
    out.push({
      platform: 'youtube',
      targetAccountId: channelId,
      commentId: str(top.id),
      commentText: text,
      postId: str(thread.videoId),
      fromUserId: str(obj(c.authorChannelId).value) || undefined,
      fromUserName: str(c.authorDisplayName) || undefined,
    });
  }
  return out;
}

/** YouTube access for a connected SocialAccount: it holds the id of a google_youtube integration in pageId. */
@Injectable()
export class SocialYoutubeService {
  private readonly logger = new Logger(SocialYoutubeService.name);

  constructor(
    private readonly google: GoogleWorkspaceService,
    private readonly integrations: IntegrationService,
    @Optional() private readonly storage?: StorageService,
  ) {}

  // shortcut: counts only this server's calls, in memory (a restart forgets today's use); read Google Cloud's
  // quota page for the exact figure.
  private readonly used = new Map<string, { day: string; units: number }>();

  quota(integrationId: string | null) {
    const day = quotaDay();
    const entry = this.used.get(integrationId ?? '');
    const used = entry?.day === day ? entry.units : 0;
    return { day, used, limit: dailyQuota(), left: Math.max(0, dailyQuota() - used) };
  }

  private spend(integrationId: string | null, units: number) {
    const { day, used } = this.quota(integrationId);
    this.used.set(integrationId ?? '', { day, units: used + units });
  }

  /** Throws before a call that would run past today's quota, so it fails with a clear message instead of a 403. */
  private reserve(integrationId: string | null, units: number) {
    const q = this.quota(integrationId);
    if (q.left < units) {
      throw new BadRequestException(
        `YouTube daily quota nearly used (${q.used}/${q.limit} units); this needs ${units}. It resets at midnight Pacific time.`,
      );
    }
    this.spend(integrationId, units);
  }

  /** Any Data API call for the studio features, metered against the daily quota. */
  async call(
    account: SocialAccount,
    method: 'GET' | 'POST' | 'PUT',
    apiPath: string,
    params: Record<string, string> = {},
    body?: unknown,
    units: number = method === 'GET' ? YT_COST.read : YT_COST.write,
  ): Promise<Record<string, unknown>> {
    const integration = await this.integration(account.businessId, account.pageId);
    this.reserve(account.pageId, units);
    return this.google.youtubeApi(integration, method, apiPath, params, body);
  }

  private async integration(businessId: string, integrationId: string | null) {
    if (!integrationId) throw new BadRequestException('Pick a YouTube connection first');
    const integration = await this.integrations.findOne(integrationId, businessId);
    if (integration.type !== (IntegrationType.GOOGLE_YOUTUBE as string)) {
      throw new BadRequestException('That connection is not a YouTube connection');
    }
    return integration;
  }

  /** Google sign-in link that adds a YouTube connection to the business (then add it as a YouTube account). */
  connectUrl(businessId: string, returnTo: string, serverOrigin: string): { url: string } {
    return this.google.startAuth(businessId, { services: ['youtube'] }, returnTo, serverOrigin);
  }

  /** The business's newest YouTube connection: used when a YouTube account is added without picking one. */
  async latestConnectionId(businessId: string): Promise<string | null> {
    return (await this.integrations.findAll(businessId, IntegrationType.GOOGLE_YOUTUBE))[0]?.id ?? null;
  }

  async channel(businessId: string, integrationId: string | null) {
    return this.google.youtubeChannel(await this.integration(businessId, integrationId));
  }

  // shortcut: in memory, so after a restart the first poll looks back one hour; persist a marker if that gap matters.
  private readonly lastPoll = new Map<string, number>();

  /** Walks newest-first pages until it reaches comments older than the last poll (at most MAX_PAGES, 1 quota unit each). */
  async newComments(account: SocialAccount, now = Date.now()): Promise<IncomingComment[]> {
    const integration = await this.integration(account.businessId, account.pageId);
    const since = new Date(Math.max(account.createdAt.getTime(), this.lastPoll.get(account.id) ?? now - LOOKBACK_MS));
    const items: Array<Record<string, unknown>> = [];
    let pageToken = '';
    for (let page = 0; page < MAX_PAGES; page++) {
      this.spend(account.pageId, YT_COST.read);
      const res = await this.google.youtubeComments(integration, account.accountId, pageToken);
      items.push(...res.items);
      const oldest = publishedAt(res.items.at(-1));
      pageToken = res.nextPageToken;
      if (!pageToken || (oldest && oldest < since)) break;
      if (page === MAX_PAGES - 1) {
        this.logger.warn(`YouTube ${account.accountName}: over ${MAX_PAGES * 50} new comments, older ones skipped`);
      }
    }
    this.lastPoll.set(account.id, now - OVERLAP_MS);
    return toIncomingComments(items, account.accountId, since);
  }

  /** Bytes of a split part kept in storage; only this business's parts can be read. */
  private async readStoredPart(businessId: string, mediaUrl: string) {
    const key = mediaUrl.slice(STORAGE_MEDIA_PREFIX.length);
    if (!this.storage || !key.startsWith(`youtube-parts/${businessId}/`) || key.includes('..')) {
      throw new BadRequestException('This video part is not available');
    }
    const data = await this.storage.getFile(key).catch(() => {
      throw new BadRequestException(
        'The video part file is gone (was the server restarted without a disk?); split again',
      );
    });
    return { data, mimetype: 'video/mp4' };
  }

  /**
   * Uploads the post's video with its options (tags, privacy, playlist, thumbnail) and the channel's description
   * footer. Thumbnail and playlist failures do not fail the upload; they come back as warnings.
   */
  async upload(account: SocialAccount, post: SocialPost): Promise<{ videoId: string; warnings: string[] }> {
    const integration = await this.integration(account.businessId, account.pageId);
    const settings = readYoutubeSettings(account.metadata);
    const opts = readPostOptions(post.options);
    const stored = post.mediaUrl.startsWith(STORAGE_MEDIA_PREFIX);
    const { data, mimetype } = stored
      ? await this.readStoredPart(account.businessId, post.mediaUrl)
      : await loadRemoteMediaBuffer(post.mediaUrl);
    const [first, ...rest] = post.caption.trim().split('\n');
    const description = [rest.join('\n').trim(), settings.footer.trim()].filter(Boolean).join('\n\n');
    this.reserve(account.pageId, YT_COST.upload);
    const videoId = await this.google.youtubeUpload(integration, {
      // YouTube titles are limited to 100 characters and descriptions to 5,000.
      title: first.trim().slice(0, 100) || 'Untitled',
      description: description.slice(0, 5000),
      data,
      mimetype: mimetype.startsWith('video/') ? mimetype : 'application/octet-stream',
      tags: opts.tags ?? settings.defaults.tags,
      categoryId: opts.categoryId ?? settings.defaults.categoryId,
      privacyStatus: opts.privacy ?? settings.defaults.privacy,
      madeForKids: opts.madeForKids ?? settings.defaults.madeForKids,
    });

    const warnings: string[] = [];
    if (opts.thumbnailUrl) {
      try {
        const thumb = await loadRemoteMediaBuffer(opts.thumbnailUrl);
        this.reserve(account.pageId, YT_COST.write);
        await this.google.youtubeSetThumbnail(integration, videoId, thumb.data, thumb.mimetype || 'image/jpeg');
      } catch (err) {
        warnings.push(`Thumbnail not set: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (opts.playlistId) {
      try {
        await this.call(
          account,
          'POST',
          'playlistItems',
          { part: 'snippet' },
          {
            snippet: { playlistId: opts.playlistId, resourceId: { kind: 'youtube#video', videoId } },
          },
        );
      } catch (err) {
        warnings.push(`Not added to the playlist: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (stored) {
      const key = post.mediaUrl.slice(STORAGE_MEDIA_PREFIX.length);
      await this.storage?.deleteFile(key).catch(err => this.logger.warn(`Could not delete ${key}: ${String(err)}`));
    }
    return { videoId, warnings };
  }

  async reply(account: SocialAccount, commentId: string, text: string): Promise<void> {
    this.reserve(account.pageId, YT_COST.write);
    await this.google.youtubeReply(await this.integration(account.businessId, account.pageId), commentId, text);
  }
}
