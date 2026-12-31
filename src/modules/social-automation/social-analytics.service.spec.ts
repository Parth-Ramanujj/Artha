import { AddSocialCommentAgent1791800000000 } from '../../database/migrations/1791800000000-AddSocialCommentAgent';
import { AddSocialPostApproval1791600000000 } from '../../database/migrations/1791600000000-AddSocialPostApproval';
import { AddSocialContentPlans1791500000000 } from '../../database/migrations/1791500000000-AddSocialContentPlans';
import { AddSocialReports1791400000000 } from '../../database/migrations/1791400000000-AddSocialReports';
import { DataSource } from 'typeorm';
import { AddSocialAutomation1788600000000 } from '../../database/migrations/1788600000000-AddSocialAutomation';
import { AddSocialAccountAiAutoReply1789600000000 } from '../../database/migrations/1789600000000-AddSocialAccountAiAutoReply';
import { AddSocialAccountSafety1791200000000 } from '../../database/migrations/1791200000000-AddSocialAccountSafety';
import { AddSocialAnalytics1791300000000 } from '../../database/migrations/1791300000000-AddSocialAnalytics';
import {
  SocialAccount,
  SocialAccountStat,
  SocialCommentLog,
  SocialCommentRule,
  SocialMediaInsight,
  SocialPost,
} from './entities/social-automation.entity';
import type { GraphResponse, MetaGraphService } from './services/meta-graph.service';
import {
  engagementRate,
  MEDIA_METRICS,
  parseInsights,
  productTypeOf,
  SocialAnalyticsService,
} from './social-analytics.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const DAY = 24 * 60 * 60_000;

describe('insights helpers', () => {
  it('uses only current metrics per type: no deprecated ones, no follows on Reels', () => {
    const all = Object.values(MEDIA_METRICS).flat();
    for (const old of [
      'impressions',
      'plays',
      'video_views',
      'clips_replays_count',
      'ig_reels_aggregated_all_plays_count',
    ])
      expect(all).not.toContain(old);
    expect(MEDIA_METRICS.REELS).not.toContain('follows');
    expect(MEDIA_METRICS.FEED).toContain('follows');
    expect(MEDIA_METRICS.STORY).toEqual(expect.arrayContaining(['replies', 'navigation']));
  });

  it('productTypeOf defaults to FEED', () => {
    expect(productTypeOf({ media_product_type: 'REELS' })).toBe('REELS');
    expect(productTypeOf({ media_product_type: 'STORY' })).toBe('STORY');
    expect(productTypeOf({ media_product_type: 'AD' })).toBe('FEED');
    expect(productTypeOf({})).toBe('FEED');
  });

  it('parseInsights keeps a missing metric as null, not zero', () => {
    const res = {
      data: [
        { name: 'reach', values: [{ value: 120 }] },
        { name: 'likes', total_value: { value: 0 } },
        { name: 'unasked', values: [{ value: 5 }] },
      ],
    };
    expect(parseInsights(res, ['reach', 'likes', 'shares'])).toEqual({ reach: 120, likes: 0, shares: null });
    expect(parseInsights({}, ['reach'])).toEqual({ reach: null });
  });

  it('engagementRate = interactions per 100 reached; unknown without reach', () => {
    expect(engagementRate({ reach: 200, total_interactions: 10 })).toBe(5);
    expect(engagementRate({ reach: 300, likes: 4, comments: 1, shares: null, saved: null })).toBe(1.67);
    expect(engagementRate({ reach: 0, total_interactions: 10 })).toBeNull();
    expect(engagementRate({ reach: null, total_interactions: 10 })).toBeNull();
    expect(engagementRate({ reach: 100 })).toBeNull();
  });
});

describe('SocialAnalyticsService', () => {
  let ds: DataSource;
  let service: SocialAnalyticsService;
  let account: SocialAccount;
  let read: jest.Mock<Promise<GraphResponse>, [string, string, Record<string, string>]>;
  const now = new Date('2026-12-11T10:00:00Z');
  const media: Record<string, unknown>[] = [];

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SocialAccount, SocialPost, SocialCommentRule, SocialCommentLog, SocialAccountStat, SocialMediaInsight],
    });
    await ds.initialize();
    const qr = ds.createQueryRunner();
    await new AddSocialAutomation1788600000000().up(qr);
    await new AddSocialAccountAiAutoReply1789600000000().up(qr);
    await new AddSocialAccountSafety1791200000000().up(qr);
    await new AddSocialReports1791400000000().up(qr);
    await new AddSocialContentPlans1791500000000().up(qr);
    await new AddSocialPostApproval1791600000000().up(qr);
    await new AddSocialCommentAgent1791800000000().up(qr);
    await new AddSocialAnalytics1791300000000().up(qr);
    await new AddSocialAnalytics1791300000000().up(qr); // idempotent
    account = await ds.getRepository(SocialAccount).save({
      businessId: 'b',
      platform: 'instagram',
      accountName: 'Shop',
      accountId: '1784',
      accessToken: 'IGtoken',
      pageId: '1784',
      metadata: '{}',
    });
    media.length = 0;
    media.push(
      {
        id: 'new',
        media_type: 'IMAGE',
        media_product_type: 'FEED',
        timestamp: new Date(now.getTime() - DAY).toISOString(),
      },
      {
        id: 'reel',
        media_type: 'VIDEO',
        media_product_type: 'REELS',
        timestamp: new Date(now.getTime() - 10 * DAY).toISOString(),
      },
    );
    read = jest.fn((path: string, _token: string, params: Record<string, string>) => {
      if (path === '1784') return Promise.resolve({ followers_count: 1500, media_count: 2 });
      if (path === '1784/insights')
        return params.metric === 'follows_and_unfollows'
          ? Promise.reject(new Error('Not available under 100 followers'))
          : Promise.resolve({ data: [{ name: params.metric, total_value: { value: 7 } }] });
      if (path === '1784/media') return Promise.resolve({ data: media });
      if (path === '1784/stories') return Promise.resolve({ data: [{ id: 'story', timestamp: now.toISOString() }] });
      if (path === 'story/insights')
        return Promise.reject(new Error('(#10) Not enough viewers for the media to show insights'));
      const metrics = params.metric.split(',');
      return Promise.resolve({ data: metrics.map(name => ({ name, values: [{ value: 10 }] })) });
    });
    service = new SocialAnalyticsService(
      ds.getRepository(SocialAccount),
      ds.getRepository(SocialAccountStat),
      ds.getRepository(SocialMediaInsight),
      { read, isTestToken: () => false } as unknown as MetaGraphService,
    );
  });

  afterEach(() => ds.destroy());

  it('stores followers today, yesterday insights (null when refused), and per-type post metrics', async () => {
    expect(await service.collect(account, now)).toEqual({ posts: 2 });
    const report = await service.report('b', account.id, 3650);
    const today = report.days.find(d => d.date === '2026-12-11');
    const yesterday = report.days.find(d => d.date === '2026-12-10');
    expect(today).toMatchObject({ followersCount: 1500, mediaCount: 2 });
    expect(yesterday?.metrics).toMatchObject({ reach: 7, follows_and_unfollows: null });

    const reel = report.posts.find(p => p.mediaId === 'reel');
    expect(Object.keys(reel?.metrics ?? {})).toEqual(MEDIA_METRICS.REELS);
    expect(reel?.engagementRate).toBe(100); // 10 interactions / 10 reach
    const insightCall = read.mock.calls.find(([path]) => path === 'reel/insights');
    expect(insightCall?.[2].metric).toBe(MEDIA_METRICS.REELS.join(','));
  });

  it('re-reads posts younger than 3 days, not older ones it already has', async () => {
    await service.collect(account, now);
    read.mockClear();
    expect(await service.collect(account, now)).toEqual({ posts: 1 });
    expect(read.mock.calls.some(([path]) => path === 'new/insights')).toBe(true);
    expect(read.mock.calls.some(([path]) => path === 'reel/insights')).toBe(false);
  });

  it('a story with fewer than 5 viewers is saved with the reason, metrics null', async () => {
    await service.collectStories(account, now);
    const [story] = (await service.report('b', account.id)).posts;
    expect(story).toMatchObject({
      productType: 'STORY',
      insightsError: 'Fewer than 5 viewers: Meta shows no insights',
    });
    expect(Object.values(story.metrics).every(v => v === null)).toBe(true);
  });

  it('when one metric is refused, reads the rest one by one', async () => {
    const base = read.getMockImplementation()!;
    read.mockImplementation((path, token, params) =>
      path === 'new/insights' && params.metric.includes(',')
        ? Promise.reject(new Error('(#100) metric profile_visits is not supported'))
        : path === 'new/insights' && params.metric === 'profile_visits'
          ? Promise.reject(new Error('not supported'))
          : base(path, token, params),
    );
    await service.collect(account, now);
    const post = (await service.report('b', account.id, 3650)).posts.find(p => p.mediaId === 'new');
    expect(post?.metrics).toMatchObject({ reach: 10, likes: 10, profile_visits: null });
    expect(post?.insightsError).toBeNull();
  });

  it('report is scoped to the business', async () => {
    await expect(service.report('other', account.id)).rejects.toThrow('Account not found');
  });
});
