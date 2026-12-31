import { AddSocialCommentAgent1791800000000 } from '../../database/migrations/1791800000000-AddSocialCommentAgent';
import { AddSocialPostApproval1791600000000 } from '../../database/migrations/1791600000000-AddSocialPostApproval';
import { AddSocialPostRecovery1792400000000 } from '../../database/migrations/1792400000000-AddSocialPostRecovery';
import { DataSource } from 'typeorm';
import { AddSocialAutomation1788600000000 } from '../../database/migrations/1788600000000-AddSocialAutomation';
import { AddSocialAccountAiAutoReply1789600000000 } from '../../database/migrations/1789600000000-AddSocialAccountAiAutoReply';
import { AddSocialAccountSafety1791200000000 } from '../../database/migrations/1791200000000-AddSocialAccountSafety';
import { AddSocialAnalytics1791300000000 } from '../../database/migrations/1791300000000-AddSocialAnalytics';
import { AddSocialReports1791400000000 } from '../../database/migrations/1791400000000-AddSocialReports';
import { AddSocialContentPlans1791500000000 } from '../../database/migrations/1791500000000-AddSocialContentPlans';
import type { AiService } from '../ai/ai.service';
import {
  SocialAccount,
  SocialCommentLog,
  SocialCommentRule,
  SocialContentPlan,
  SocialMediaInsight,
  SocialPost,
} from './entities/social-automation.entity';
import type { SocialAiMediaService } from './social-ai-media.service';
import {
  assembleCaption,
  cleanHashtags,
  cleanPlan,
  complianceNotes,
  creativeHtml,
  festivalsIn,
  fixedDays,
} from './social-content.builder';
import { SocialContentService } from './social-content.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

describe('festivals', () => {
  it("adds fixed days and rule-based ones (Mother's Day = 2nd Sunday of May)", () => {
    expect(fixedDays(2027).find(d => d.name === "Mother's Day")?.date).toBe('2027-05-09');
    expect(festivalsIn('2027-01').map(f => f.name)).toEqual([
      'New Year',
      'Uttarayan / Makar Sankranti',
      'Republic Day',
    ]);
  });
  it("adds the agency's own dated lines and ignores bad ones", () => {
    const list = festivalsIn('2027-10', '2027-10-29 Diwali\nDiwali sometime\n2027-11-01 Next month');
    expect(list).toEqual([
      { date: '2027-10-02', name: 'Gandhi Jayanti' },
      { date: '2027-10-29', name: 'Diwali' },
    ]);
  });
});

describe('captions and hashtags', () => {
  it('cleans hashtags: one #, no duplicates, Gujarati kept, at most 15', () => {
    expect(cleanHashtags(['#Surat', 'surat', '##food lover', 'ગુજરાતી', ''])).toEqual([
      '#Surat',
      '#foodlover',
      '#ગુજરાતી',
    ]);
    expect(cleanHashtags(Array.from({ length: 30 }, (_, i) => `t${i}`))).toHaveLength(15);
  });
  it('the posted caption never passes 2,200 characters, hashtags kept', () => {
    const full = assembleCaption('x'.repeat(3000), 'Order on WhatsApp', ['#a', '#b']);
    expect(full.length).toBeLessThanOrEqual(2200);
    expect(full.endsWith('Order on WhatsApp\n\n#a #b')).toBe(true);
  });
  it('flags sponsored posts and music rights on reels', () => {
    expect(complianceNotes('Collab with a local influencer', 'FEED')[0]).toContain('Paid partnership');
    expect(complianceNotes('New menu', 'REELS')[0]).toContain('music');
    expect(complianceNotes('New menu', 'FEED')).toEqual([]);
  });
});

describe('cleanPlan', () => {
  const festivals = [{ date: '2027-01-26', name: 'Republic Day' }];
  it('keeps items in the month, fixes types and times, and drops festivals the AI invented or moved', () => {
    const plan = cleanPlan(
      [
        { date: '2027-01-26', time: '10:00', productType: 'reels', topic: 'Flag sweets', festival: 'Republic Day' },
        { date: '2027-01-20', time: 'evening', productType: 'carousel', topic: 'Menu', festival: 'Republic Day' },
        { date: '2027-01-05', topic: 'Holi offer', festival: 'Holi' },
        { date: '2027-02-01', topic: 'Next month' },
        { date: '2027-01-03', topic: '' },
      ],
      '2027-01',
      festivals,
    );
    expect(plan).toEqual([
      { date: '2027-01-05', time: '19:00', productType: 'FEED', topic: 'Holi offer', idea: '', festival: null },
      { date: '2027-01-20', time: '19:00', productType: 'FEED', topic: 'Menu', idea: '', festival: null },
      {
        date: '2027-01-26',
        time: '10:00',
        productType: 'REELS',
        topic: 'Flag sweets',
        idea: '',
        festival: 'Republic Day',
      },
    ]);
    expect(cleanPlan('not a list', '2027-01', festivals)).toEqual([]);
  });
});

describe('creativeHtml', () => {
  it('escapes the headline and only accepts data: image URLs', () => {
    const html = creativeHtml({
      photo: 'https://evil.example/x.png',
      logo: 'data:image/png;base64,AAAA',
      headline: '<img src=x onerror=alert(1)>',
      shape: 'square',
      brandColor: 'red;}body{display:none',
    });
    expect(html).toContain('class="photo" src=""');
    expect(html).toContain('src="data:image/png;base64,AAAA"');
    expect(html).toContain('&lt;img src=x');
    expect(html).not.toContain('display:none');
  });
});

describe('SocialContentService', () => {
  let ds: DataSource;
  let account: SocialAccount;
  let complete: jest.Mock;
  let service: SocialContentService;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SocialAccount, SocialPost, SocialCommentRule, SocialCommentLog, SocialMediaInsight, SocialContentPlan],
    });
    await ds.initialize();
    const qr = ds.createQueryRunner();
    for (const m of [
      new AddSocialAutomation1788600000000(),
      new AddSocialAccountAiAutoReply1789600000000(),
      new AddSocialAccountSafety1791200000000(),
      new AddSocialAnalytics1791300000000(),
      new AddSocialReports1791400000000(),
      new AddSocialContentPlans1791500000000(),
      new AddSocialContentPlans1791500000000(), // idempotent
      new AddSocialPostApproval1791600000000(),
      new AddSocialPostRecovery1792400000000(),
      new AddSocialCommentAgent1791800000000(),
    ])
      await m.up(qr);
    account = await ds.getRepository(SocialAccount).save({
      businessId: 'b',
      platform: 'instagram',
      accountName: 'Sweets',
      accountId: '1784',
      accessToken: 'IG',
      pageId: '1784',
      metadata: '{}',
    });
    complete = jest.fn();
    service = new SocialContentService(
      ds.getRepository(SocialAccount),
      ds.getRepository(SocialMediaInsight),
      ds.getRepository(SocialContentPlan),
      { complete } as unknown as AiService,
      {} as SocialAiMediaService,
    );
  });

  afterEach(() => ds.destroy());

  it('saves a cleaned profile and keeps it per account', async () => {
    const saved = await service.saveProfile('b', account.id, {
      businessInfo: '  Sweet shop in Surat ',
      language: 'xx' as 'en',
      brandColor: 'red',
      festivals: '2027-10-29 Diwali',
    });
    expect(saved).toMatchObject({
      businessInfo: 'Sweet shop in Surat',
      language: 'gu-latn',
      festivals: '2027-10-29 Diwali',
    });
    expect(saved.brandColor).toBeUndefined();
    await expect(service.getProfile('other-business', account.id)).rejects.toThrow('Account not found');
  });

  it('makes a monthly plan with only the listed festivals, saves it, and replaces it on a re-plan', async () => {
    await service.saveProfile('b', account.id, { festivals: '2027-10-29 Diwali' });
    complete.mockResolvedValue({
      content:
        'Here is the plan: [{"date":"2027-10-29","time":"18:00","productType":"REELS","topic":"Diwali boxes","idea":"Show the box","festival":"Diwali"},{"date":"2027-10-12","productType":"FEED","topic":"Navratri","festival":"Navratri"}]',
    });
    const plan = await service.plan('b', account.id, '2027-10', 4, new Date('2027-09-20T00:00:00Z'));
    expect(plan.items.map(i => [i.date, i.festival])).toEqual([
      ['2027-10-12', null],
      ['2027-10-29', 'Diwali'],
    ]);
    const [[messages]] = complete.mock.calls as [[{ content: string }[]]];
    expect(messages[1].content).toContain('2027-10-29 Diwali');
    expect(messages[1].content).toContain('Not enough past posts');
    await service.plan('b', account.id, '2027-10', 4, new Date('2027-09-20T00:00:00Z'));
    expect(await ds.getRepository(SocialContentPlan).count()).toBe(1);
    expect((await service.getPlan('b', account.id, '2027-10')).items).toHaveLength(2);
  });

  it('caption pack: cleans hashtags, adds alt text for images, a script for reels, and warnings', async () => {
    complete.mockResolvedValue({
      content: JSON.stringify({
        caption: 'Navi mithai aavi gayi! 🎉',
        cta: 'WhatsApp par order karo',
        hashtags: ['#surat', 'mithai'],
        altText: 'A box of sweets',
        reelScript: {
          hook: 'Open the box',
          scenes: [{ seconds: '0-3', shot: 'Box', onScreenText: 'New', voiceover: 'Juo' }],
        },
      }),
    });
    const feed = await service.captionPack('b', account.id, { topic: 'New sweets box' });
    expect(feed).toMatchObject({ hashtags: ['#surat', '#mithai'], altText: 'A box of sweets', reelScript: null });
    expect(feed.full).toBe('Navi mithai aavi gayi! 🎉\n\nWhatsApp par order karo\n\n#surat #mithai');
    expect(feed.notes[0]).toContain('Only 2 hashtags');
    const reel = await service.captionPack('b', account.id, { topic: 'Sponsored collab', productType: 'REELS' });
    expect(reel.altText).toBeNull();
    expect(reel.reelScript?.scenes).toHaveLength(1);
    expect(reel.notes.join(' ')).toContain('Paid partnership');
  });

  it('a non-JSON AI answer is an error, not an empty caption', async () => {
    complete.mockResolvedValue({ content: 'Sorry, I cannot help' });
    await expect(service.captionPack('b', account.id, { topic: 'x' })).rejects.toThrow('did not return a caption');
  });

  it('trend ideas: built from the best posts and the agency notes (fenced), cleaned', async () => {
    const insights = ds.getRepository(SocialMediaInsight);
    for (const [caption, likes] of [
      ['Kaju katli making reel', 900],
      ['Shop photo', 10],
    ] as const) {
      await insights.save({
        businessId: 'b',
        accountId: account.id,
        mediaId: caption,
        productType: 'REELS',
        caption,
        postedAt: new Date(),
        metrics: JSON.stringify({ likes }),
      });
    }
    complete.mockResolvedValue({
      content: JSON.stringify([
        {
          topic: 'Behind the counter',
          format: 'reels',
          idea: 'Show sweets being made.',
          why: 'Best post was a making reel',
        },
        { topic: '', idea: 'dropped: no topic' },
        { topic: 'Odd format', format: 'LIVE', idea: 'Falls back to a feed post.', why: 'note' },
      ]),
    });
    const res = await service.trendIdeas('b', account.id, 'Uttarayan kite songs are trending');
    expect(res.ideas).toEqual([
      {
        topic: 'Behind the counter',
        format: 'REELS',
        idea: 'Show sweets being made.',
        why: 'Best post was a making reel',
      },
      { topic: 'Odd format', format: 'FEED', idea: 'Falls back to a feed post.', why: 'note' },
    ]);
    const prompt = (complete.mock.calls[0] as [{ content: string }[]])[0][1].content;
    expect(prompt.indexOf('Kaju katli')).toBeLessThan(prompt.indexOf('Shop photo'));
    expect(prompt).toContain('Uttarayan kite songs are trending');
    expect(res.basedOn).toEqual({ topPosts: 2, notes: true });
  });

  it('keeps up to 10 clean competitor usernames in the profile', async () => {
    const saved = await service.saveProfile('b', account.id, { competitors: ['@Rival', 'rival', 'bad name'] });
    expect(saved.competitors).toEqual(['rival']);
  });
});
