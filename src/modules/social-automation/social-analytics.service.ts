import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { BusinessService } from '../business/business.service';
import { SocialAccount, SocialAccountStat, SocialMediaInsight } from './entities/social-automation.entity';
import { MetaGraphService, type GraphResponse } from './services/meta-graph.service';

export type ProductType = 'FEED' | 'REELS' | 'STORY';
export type Metrics = Record<string, number | null>;

/**
 * Metrics Meta supports per media product type (Media Insights reference, v27.0). Deprecated ones
 * (impressions, plays, video_views, clips_replays_count, ig_reels_aggregated_all_plays_count) are left out,
 * and Reels have no `follows` or `profile_visits`.
 */
export const MEDIA_METRICS: Record<ProductType, string[]> = {
  FEED: ['reach', 'views', 'likes', 'comments', 'shares', 'saved', 'follows', 'profile_visits', 'total_interactions'],
  REELS: ['reach', 'views', 'likes', 'comments', 'shares', 'saved', 'ig_reels_avg_watch_time', 'total_interactions'],
  STORY: ['reach', 'views', 'shares', 'follows', 'profile_visits', 'replies', 'navigation', 'total_interactions'],
};

/** Account insights read for one day with metric_type=total_value. */
export const ACCOUNT_METRICS = [
  'reach',
  'views',
  'accounts_engaged',
  'total_interactions',
  'likes',
  'comments',
  'shares',
  'saves',
  'follows_and_unfollows',
];

const DAY_MS = 24 * 60 * 60_000;
const COLLECT_EVERY_MS = 60 * 60_000; // hourly: stories live 24 hours, so an hourly poll catches each one
const FRESH_FOR_MS = 3 * DAY_MS; // Meta's numbers can lag 48 hours: posts younger than this are re-read daily
const MEDIA_PAGE = 50;
const MAX_MEDIA = 100;

/** Meta's media_product_type, defaulting to FEED (older posts and ads carry none or AD). */
export function productTypeOf(media: { media_product_type?: unknown }): ProductType {
  const t = typeof media.media_product_type === 'string' ? media.media_product_type : '';
  return t === 'REELS' || t === 'STORY' ? t : 'FEED';
}

/**
 * Reads an insights response into {metric: value}. A metric Meta did not return stays null, so
 * "no data yet" never shows as 0.
 */
export function parseInsights(res: GraphResponse, requested: string[]): Metrics {
  const out: Metrics = Object.fromEntries(requested.map(m => [m, null]));
  for (const row of (Array.isArray(res.data) ? res.data : []) as Record<string, unknown>[]) {
    const name = typeof row.name === 'string' ? row.name : '';
    if (!(name in out)) continue;
    const total = (row.total_value as { value?: unknown } | undefined)?.value;
    const first = (row.values as { value?: unknown }[] | undefined)?.[0]?.value;
    const value = typeof total === 'number' ? total : typeof first === 'number' ? first : null;
    out[name] = value;
  }
  return out;
}

/** Interactions per 100 people reached; null when reach is unknown or zero. */
export function engagementRate(metrics: Metrics): number | null {
  const reach = metrics.reach;
  const interactions =
    metrics.total_interactions ??
    (['likes', 'comments', 'shares', 'saved'].some(k => typeof metrics[k] === 'number')
      ? ['likes', 'comments', 'shares', 'saved'].reduce((sum, k) => sum + (metrics[k] ?? 0), 0)
      : null);
  if (!reach || interactions === null) return null;
  return Math.round((interactions / reach) * 10_000) / 100;
}

const isoDate = (d: Date): string => d.toISOString().slice(0, 10);
const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/**
 * Instagram analytics: a daily snapshot of followers and account insights, and insights per post, reel
 * and story. Read-only, so it runs even when the account is paused or in test mode.
 */
@Injectable()
export class SocialAnalyticsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SocialAnalyticsService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(
    @InjectRepository(SocialAccount, 'data') private readonly accountRepo: Repository<SocialAccount>,
    @InjectRepository(SocialAccountStat, 'data') private readonly statRepo: Repository<SocialAccountStat>,
    @InjectRepository(SocialMediaInsight, 'data') private readonly insightRepo: Repository<SocialMediaInsight>,
    private readonly metaGraph: MetaGraphService,
    @Optional() private readonly businesses?: BusinessService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.tick(), COLLECT_EVERY_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Hourly: stories of every Instagram account, plus the full daily collection once per UTC day. */
  async tick(now = new Date()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const accounts = await this.withToken()
        .where('a.platform = :p AND a.status = :s', { p: 'instagram', s: 'connected' })
        .getMany();
      const stopped = new Set(await this.businesses?.suspendedIds());
      for (const account of accounts) {
        if (stopped.has(account.businessId)) continue;
        if (this.metaGraph.isTestToken(account.accessToken)) continue;
        await this.collectStories(account, now).catch(err =>
          this.logger.warn(`Instagram stories of ${account.accountName} failed: ${errMsg(err)}`),
        );
        try {
          if (!(await this.statRepo.exists({ where: { accountId: account.id, date: isoDate(now) } }))) {
            await this.collect(account, now);
          }
        } catch (err) {
          this.logger.warn(`Instagram analytics for ${account.accountName} failed: ${errMsg(err)}`);
        }
      }
    } finally {
      this.running = false;
    }
  }

  /** Followers today, yesterday's account insights, and insights for new or recent posts. */
  async collect(account: SocialAccount, now = new Date()): Promise<{ posts: number }> {
    const ig = encodeURIComponent(account.accountId);
    const token = account.accessToken;

    const profile = await this.metaGraph.read(ig, token, { fields: 'followers_count,media_count' });
    // One call per metric: a metric Meta refuses (e.g. follows_and_unfollows under 100 followers) stays null
    // instead of failing the rest.
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const range = {
      period: 'day',
      metric_type: 'total_value',
      since: String((today - DAY_MS) / 1000),
      until: String(today / 1000),
    };
    const day: Metrics = {};
    for (const metric of ACCOUNT_METRICS) {
      day[metric] = await this.metaGraph
        .read(`${ig}/insights`, token, { metric, ...range })
        .then(res => parseInsights(res, [metric])[metric])
        .catch(() => null);
    }
    await this.upsertStat(account, isoDate(new Date(today - DAY_MS)), { metrics: JSON.stringify(day) });

    const media: Record<string, unknown>[] = [];
    let after: string | undefined;
    do {
      const page = await this.metaGraph.read(`${ig}/media`, token, {
        fields: 'id,media_type,media_product_type,caption,permalink,timestamp',
        limit: String(MEDIA_PAGE),
        ...(after ? { after } : {}),
      });
      media.push(...((page.data as Record<string, unknown>[] | undefined) ?? []));
      const paging = page.paging as { next?: string; cursors?: { after?: string } } | undefined;
      after = paging?.next ? paging.cursors?.after : undefined;
    } while (after && media.length < MAX_MEDIA);

    const known = new Map(
      (
        await this.insightRepo.find({
          where: { mediaId: In(media.map(m => String(m.id))) },
          select: { id: true, mediaId: true, fetchedAt: true },
        })
      ).map(r => [r.mediaId, r]),
    );
    let refreshed = 0;
    for (const m of media.slice(0, MAX_MEDIA)) {
      const postedAt = new Date(String(m.timestamp));
      const seen = known.get(String(m.id));
      if (seen?.fetchedAt && now.getTime() - postedAt.getTime() > FRESH_FOR_MS) continue;
      await this.saveMediaInsights(account, m, now);
      refreshed++;
    }
    // Last: this row is what tells tick() that today is done, so a failure above is tried again next hour.
    await this.upsertStat(account, isoDate(now), {
      followersCount: typeof profile.followers_count === 'number' ? profile.followers_count : null,
      mediaCount: typeof profile.media_count === 'number' ? profile.media_count : null,
    });
    return { posts: refreshed };
  }

  /** Live stories (24 hours): Instagram Login has no story_insights webhook, so they are polled hourly. */
  async collectStories(account: SocialAccount, now = new Date()): Promise<void> {
    const res = await this.metaGraph.read(`${encodeURIComponent(account.accountId)}/stories`, account.accessToken, {
      fields: 'id,media_type,media_product_type,caption,permalink,timestamp',
    });
    for (const story of (res.data as Record<string, unknown>[] | undefined) ?? []) {
      await this.saveMediaInsights(account, { ...story, media_product_type: 'STORY' }, now);
    }
  }

  private async saveMediaInsights(account: SocialAccount, m: Record<string, unknown>, now: Date): Promise<void> {
    const productType = productTypeOf(m);
    const wanted = MEDIA_METRICS[productType];
    let metrics: Metrics = Object.fromEntries(wanted.map(k => [k, null]));
    let insightsError: string | null = null;
    try {
      metrics = parseInsights(
        await this.metaGraph.read(`${encodeURIComponent(String(m.id))}/insights`, account.accessToken, {
          metric: wanted.join(','),
        }),
        wanted,
      );
    } catch (err) {
      const message = errMsg(err);
      if (/\(#10\)|not enough viewers/i.test(message)) {
        insightsError = 'Fewer than 5 viewers: Meta shows no insights';
      } else {
        // One unsupported metric fails the whole request; read them one by one so the rest still show.
        for (const metric of wanted) {
          metrics[metric] = await this.metaGraph
            .read(`${encodeURIComponent(String(m.id))}/insights`, account.accessToken, { metric })
            .then(res => parseInsights(res, [metric])[metric])
            .catch(() => null);
        }
        if (wanted.every(k => metrics[k] === null)) insightsError = message.slice(0, 500);
      }
    }
    const row = {
      businessId: account.businessId,
      accountId: account.id,
      mediaId: String(m.id),
      productType,
      mediaType: str(m.media_type),
      caption: str(m.caption)?.slice(0, 2200) ?? null,
      permalink: str(m.permalink),
      postedAt: new Date(String(m.timestamp)),
      metrics: JSON.stringify(metrics),
      insightsError,
      fetchedAt: now,
    };
    const existing = await this.insightRepo.findOne({ where: { mediaId: row.mediaId }, select: { id: true } });
    await this.insightRepo.save(existing ? { ...row, id: existing.id } : this.insightRepo.create(row));
  }

  private async upsertStat(account: SocialAccount, date: string, patch: Partial<SocialAccountStat>): Promise<void> {
    const existing = await this.statRepo.findOne({ where: { accountId: account.id, date } });
    await this.statRepo.save(
      existing
        ? { ...existing, ...patch }
        : this.statRepo.create({ businessId: account.businessId, accountId: account.id, date, ...patch }),
    );
  }

  /** Followers per day, day insights, and posts with metrics and engagement rate, newest first. */
  async report(businessId: string, accountId: string, days = 90) {
    const account = await this.accountRepo.findOne({ where: { id: accountId, businessId } });
    if (!account) throw new NotFoundException('Account not found');
    const since = isoDate(new Date(Date.now() - days * DAY_MS));
    const stats = (await this.statRepo.find({ where: { accountId }, order: { date: 'ASC' } })).filter(
      s => s.date >= since,
    );
    const posts = await this.insightRepo.find({ where: { accountId }, order: { postedAt: 'DESC' }, take: MAX_MEDIA });
    return {
      account: { id: account.id, accountName: account.accountName },
      days: stats.map(s => ({
        date: s.date,
        followersCount: s.followersCount,
        mediaCount: s.mediaCount,
        metrics: JSON.parse(s.metrics || '{}') as Metrics,
      })),
      posts: posts.map(p => {
        const metrics = JSON.parse(p.metrics || '{}') as Metrics;
        return {
          mediaId: p.mediaId,
          productType: p.productType,
          mediaType: p.mediaType,
          caption: p.caption,
          permalink: p.permalink,
          postedAt: p.postedAt,
          metrics,
          engagementRate: engagementRate(metrics),
          insightsError: p.insightsError,
          fetchedAt: p.fetchedAt,
        };
      }),
    };
  }

  /** "Refresh now" from the dashboard. */
  async refresh(businessId: string, accountId: string): Promise<{ posts: number }> {
    const account = await this.withToken()
      .where('a.id = :accountId AND a.businessId = :businessId', { accountId, businessId })
      .getOne();
    if (!account) throw new NotFoundException('Account not found');
    if (account.platform !== 'instagram') throw new BadRequestException('Analytics are for Instagram accounts');
    if (this.metaGraph.isTestToken(account.accessToken)) return { posts: 0 };
    try {
      await this.collectStories(account);
      return await this.collect(account);
    } catch (err) {
      const message = errMsg(err);
      throw new BadRequestException(
        /permission|\(#10\)|\(#200\)/i.test(message)
          ? `${message}. Reconnect Instagram so it can ask for the insights permission.`
          : message,
      );
    }
  }

  private withToken() {
    return this.accountRepo.createQueryBuilder('a').addSelect('a.accessToken');
  }
}
