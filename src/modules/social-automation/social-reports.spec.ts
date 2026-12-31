import { AddSocialCommentAgent1791800000000 } from '../../database/migrations/1791800000000-AddSocialCommentAgent';
import { AddSocialPostApproval1791600000000 } from '../../database/migrations/1791600000000-AddSocialPostApproval';
import { AddSocialContentPlans1791500000000 } from '../../database/migrations/1791500000000-AddSocialContentPlans';
import { DataSource } from 'typeorm';
import { AddSocialAutomation1788600000000 } from '../../database/migrations/1788600000000-AddSocialAutomation';
import { AddSocialAccountAiAutoReply1789600000000 } from '../../database/migrations/1789600000000-AddSocialAccountAiAutoReply';
import { AddSocialAccountSafety1791200000000 } from '../../database/migrations/1791200000000-AddSocialAccountSafety';
import { AddSocialAnalytics1791300000000 } from '../../database/migrations/1791300000000-AddSocialAnalytics';
import { AddSocialReports1791400000000 } from '../../database/migrations/1791400000000-AddSocialReports';
import type { AiService } from '../ai/ai.service';
import type { IntegrationService } from '../integrations/integration.service';
import {
  SocialAccount,
  SocialAccountStat,
  SocialCommentLog,
  SocialCommentRule,
  SocialMediaInsight,
  SocialPost,
  SocialReport,
} from './entities/social-automation.entity';
import {
  buildReportData,
  lastFullPeriod,
  renderReportHtml,
  templateNarrative,
  unknownNumbers,
  type DayRow,
  type PostRow,
} from './social-report.builder';
import { SocialReportsService } from './social-reports.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const TZ = 'Asia/Kolkata';
// Thursday 11 Dec 2026, 10:00 IST
const NOW = new Date('2026-12-11T04:30:00Z');

describe('lastFullPeriod', () => {
  it('week = last complete Monday-Sunday, and the week before it', () => {
    expect(lastFullPeriod('week', NOW, TZ)).toEqual({
      start: '2026-11-30',
      end: '2026-12-06',
      previousStart: '2026-11-23',
      previousEnd: '2026-11-29',
    });
  });
  it('on a Monday the week that just ended counts', () => {
    expect(lastFullPeriod('week', new Date('2026-12-07T04:30:00Z'), TZ).end).toBe('2026-12-06');
  });
  it('month = last calendar month, and the month before it', () => {
    expect(lastFullPeriod('month', NOW, TZ)).toEqual({
      start: '2026-11-01',
      end: '2026-11-30',
      previousStart: '2026-10-01',
      previousEnd: '2026-10-31',
    });
    expect(lastFullPeriod('month', new Date('2027-01-05T04:30:00Z'), TZ).start).toBe('2026-12-01');
  });
});

const day = (date: string, followersCount: number, reach: number): DayRow => ({
  date,
  followersCount,
  metrics: { reach, views: reach * 2, total_interactions: 10, accounts_engaged: 5 },
});
// 10:00 IST on the given date
const post = (date: string, productType: string, likes: number, reach: number): PostRow => ({
  productType,
  caption: `Post ${date}`,
  permalink: `https://instagram.com/p/${date}`,
  postedAt: new Date(`${date}T04:30:00Z`),
  metrics: {
    likes,
    reach,
    shares: 1,
    saved: 2,
    follows: productType === 'REELS' ? null : 1,
    total_interactions: likes,
  },
});

const range = lastFullPeriod('week', NOW, TZ);
const days = [
  day('2026-11-23', 1000, 100),
  day('2026-11-29', 1010, 100),
  day('2026-11-30', 1010, 200),
  day('2026-12-06', 1050, 300),
];
const posts = [
  post('2026-12-01', 'REELS', 90, 300), // Tuesday
  post('2026-12-02', 'FEED', 20, 200), // Wednesday
  post('2026-12-05', 'FEED', 5, 100), // Saturday
  post('2026-11-24', 'REELS', 60, 200), // Tuesday, previous week
];
const data = buildReportData({ period: 'week', range, days, posts, history: posts, tz: TZ });

describe('buildReportData', () => {
  it('compares this period with the previous one', () => {
    const k = Object.fromEntries(data.kpis.map(x => [x.key, x]));
    expect(k.followers).toEqual({ key: 'followers', current: 1050, previous: 1010, changePct: 4 });
    expect(k.followerGrowth).toMatchObject({ current: 40, previous: 10, changePct: 300 });
    expect(k.reach).toMatchObject({ current: 500, previous: 200, changePct: 150 });
    expect(k.posts).toMatchObject({ current: 3, previous: 1 });
  });

  it('top 5 lists only this period, highest first; a missing metric is left out', () => {
    expect(data.top.likes.map(p => p.value)).toEqual([90, 20, 5]);
    expect(data.top.follows).toHaveLength(2); // the reel has no follows
  });

  it('best type and best day come from the data; a slot needs 2 posts', () => {
    expect(data.bestType).toBe('REELS');
    expect(data.bestDay).toEqual({ weekday: 'Tuesday', posts: 2, avgEngagementRate: 30 });
    expect(data.bestHour).toEqual({ hour: 10, posts: 4, avgEngagementRate: 18.75 });
  });
});

describe('unknownNumbers', () => {
  it('accepts numbers from the data, rounded or with separators', () => {
    expect(unknownNumbers('Reach 500 (+150%), followers 1,050, 4% up, eng 18.8%, on 2026-12-06', data)).toEqual([]);
  });
  it('flags any number that is not in the data', () => {
    expect(unknownNumbers('Followers grew by 47 and reach by 12.5%', data)).toEqual(['47', '12.5']);
  });
  it('the no-AI summary always passes the check, in both languages', () => {
    expect(unknownNumbers(templateNarrative(data, 'gu'), data)).toEqual([]);
    expect(unknownNumbers(templateNarrative(data, 'en'), data)).toEqual([]);
    expect(templateNarrative(data, 'gu')).toContain('followers chhe');
  });
});

describe('renderReportHtml', () => {
  it('escapes captions and text so a caption cannot inject HTML', () => {
    const evil = buildReportData({
      period: 'week',
      range,
      days,
      posts: [{ ...posts[0], caption: '<script>alert(1)</script>' }],
      history: [],
      tz: TZ,
    });
    const html = renderReportHtml(evil, 'a <b>', 'Shop & Co', 'en');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('Shop &amp; Co');
  });
});

describe('SocialReportsService', () => {
  let ds: DataSource;
  let account: SocialAccount;
  let complete: jest.Mock;
  let sendEmail: jest.Mock;
  let service: SocialReportsService;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        SocialAccount,
        SocialPost,
        SocialCommentRule,
        SocialCommentLog,
        SocialAccountStat,
        SocialMediaInsight,
        SocialReport,
      ],
    });
    await ds.initialize();
    const qr = ds.createQueryRunner();
    await new AddSocialAutomation1788600000000().up(qr);
    await new AddSocialAccountAiAutoReply1789600000000().up(qr);
    await new AddSocialAccountSafety1791200000000().up(qr);
    await new AddSocialAnalytics1791300000000().up(qr);
    await new AddSocialReports1791400000000().up(qr);
    await new AddSocialContentPlans1791500000000().up(qr);
    await new AddSocialPostApproval1791600000000().up(qr);
    await new AddSocialCommentAgent1791800000000().up(qr);
    await new AddSocialReports1791400000000().up(qr); // idempotent
    account = await ds.getRepository(SocialAccount).save({
      businessId: 'b',
      platform: 'instagram',
      accountName: 'Shop',
      accountId: '1784',
      accessToken: 'IG',
      pageId: '1784',
      metadata: '{}',
      reportSettings: JSON.stringify({ enabled: true, language: 'en', emails: ['owner@shop.in'] }),
    });
    await ds.getRepository(SocialAccountStat).save(
      days.map(d => ({
        businessId: 'b',
        accountId: account.id,
        date: d.date,
        followersCount: d.followersCount,
        metrics: JSON.stringify(d.metrics),
      })),
    );
    await ds.getRepository(SocialMediaInsight).save(
      posts.map((p, i) => ({
        businessId: 'b',
        accountId: account.id,
        mediaId: `m${i}`,
        productType: p.productType,
        caption: p.caption,
        permalink: p.permalink,
        postedAt: p.postedAt,
        metrics: JSON.stringify(p.metrics),
      })),
    );
    complete = jest.fn();
    sendEmail = jest.fn().mockResolvedValue({ success: true });
    service = new SocialReportsService(
      ds.getRepository(SocialAccount),
      ds.getRepository(SocialAccountStat),
      ds.getRepository(SocialMediaInsight),
      ds.getRepository(SocialReport),
      { complete } as unknown as AiService,
      {
        findAll: () => Promise.resolve([{ id: 'mail', type: 'email_smtp' }]),
        sendEmail,
      } as unknown as IntegrationService,
    );
    jest.spyOn(service, 'pdf').mockResolvedValue(Buffer.from('%PDF'));
  });

  afterEach(() => ds.destroy());

  it('keeps an AI summary whose numbers are all in the data, and emails HTML + PDF', async () => {
    complete.mockResolvedValue({ content: 'Reach rose to 500, up 150%. Reels did best.' });
    const report = await service.generate(account, 'week', NOW);
    expect(report).toMatchObject({
      narrativeSource: 'ai',
      start: '2026-11-30',
      sentTo: 'email:owner@shop.in',
      sendError: null,
    });
    const [, , msg] = sendEmail.mock.calls[0] as [
      string,
      string,
      { html: string; attachments: { filename: string }[] },
    ];
    expect(msg.html).toContain('Reach rose to 500');
    expect(msg.attachments[0].filename).toBe('instagram-week-2026-11-30.pdf');
  });

  it('retries once when the AI invents a number, then falls back to the plain summary', async () => {
    complete.mockResolvedValue({ content: 'Followers grew by 47!' });
    const report = await service.generate(account, 'week', NOW, false);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(report.narrativeSource).toBe('template');
    expect(report.narrative).not.toContain('47');
  });

  it('the hourly run sends each period once, after 9:00 on the first day', async () => {
    complete.mockResolvedValue({ content: 'Reach was 500.' });
    const monday8 = new Date('2026-12-07T02:30:00Z'); // 08:00 IST Monday
    await service.tick(monday8);
    expect(await ds.getRepository(SocialReport).count({ where: { period: 'week' } })).toBe(0);
    const monday10 = new Date('2026-12-07T04:30:00Z');
    await service.tick(monday10);
    await service.tick(monday10);
    expect(await ds.getRepository(SocialReport).count({ where: { period: 'week' } })).toBe(1);
  });

  it("makes no report once Mira's hire has ended", async () => {
    const planEnded = jest.fn().mockResolvedValue(true);
    Object.assign(service, { limits: { planEnded } });
    await service.tick(new Date('2026-12-07T04:30:00Z'));
    expect(planEnded).toHaveBeenCalledWith('b', 'social');
    expect(complete).not.toHaveBeenCalled();
    expect(await ds.getRepository(SocialReport).count()).toBe(0);
  });

  it('settings are cleaned when saved', async () => {
    const saved = await service.saveSettings('b', account.id, {
      enabled: true,
      language: 'xx' as 'en',
      emails: [' a@b.in ', ''],
    });
    expect(saved).toEqual({ enabled: true, language: 'gu', emails: ['a@b.in'], telegramChatId: undefined });
    await expect(service.getSettings('other', account.id)).rejects.toThrow('Account not found');
  });
});
