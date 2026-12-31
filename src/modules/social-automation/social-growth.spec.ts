import { DataSource } from 'typeorm';
import { AddSocialAutomation1788600000000 } from '../../database/migrations/1788600000000-AddSocialAutomation';
import { AddSocialMessages1789400000000 } from '../../database/migrations/1789400000000-AddSocialMessages';
import { AddSocialAccountAiAutoReply1789600000000 } from '../../database/migrations/1789600000000-AddSocialAccountAiAutoReply';
import { AddSocialAccountSafety1791200000000 } from '../../database/migrations/1791200000000-AddSocialAccountSafety';
import { AddSocialReports1791400000000 } from '../../database/migrations/1791400000000-AddSocialReports';
import { AddSocialContentPlans1791500000000 } from '../../database/migrations/1791500000000-AddSocialContentPlans';
import { AddSocialPostApproval1791600000000 } from '../../database/migrations/1791600000000-AddSocialPostApproval';
import { AddSocialPostRecovery1792400000000 } from '../../database/migrations/1792400000000-AddSocialPostRecovery';
import { AddSocialCommentAgent1791800000000 } from '../../database/migrations/1791800000000-AddSocialCommentAgent';
import { AddSocialHashtagSearches1792000000000 } from '../../database/migrations/1792000000000-AddSocialHashtagSearches';
import { Business } from '../business/entities/business.entity';
import { Agent } from '../workflow/entities/agent.entity';
import { Lead } from '../workflow/entities/lead.entity';
import { WorkflowRun } from '../workflow/entities/workflow-run.entity';
import { LeadService } from '../workflow/lead.service';
import {
  SocialAccount,
  SocialCommentLog,
  SocialCommentRule,
  SocialDmThread,
  SocialHashtagSearch,
  SocialMessage,
  SocialPost,
} from './entities/social-automation.entity';
import { MetaGraphService } from './services/meta-graph.service';
import { cleanUsernames } from './social-content.service';
import { benchmark, cleanHashtag, postsCsv, relatedHashtags, SocialGrowthService } from './social-growth.service';
import AdmZip from 'adm-zip';
import { PassThrough } from 'node:stream';
import { loadRemoteMediaBuffer } from '../../common/media/load-remote-media';

jest.mock('../../common/media/load-remote-media', () => ({ loadRemoteMediaBuffer: jest.fn() }));
// Jest maps the ESM-only archiver 8 to a stub; exceljs's CommonJS archiver has the same streaming API.
jest.mock('archiver', () => {
  const archiver = jest.requireActual<(f: string, o: object) => object>(
    '../../../node_modules/exceljs/node_modules/archiver',
  );
  return { ZipArchive: jest.fn((o: object) => archiver('zip', o)) };
});

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

describe('growth helpers', () => {
  it('benchmarks public counts: averages, engagement per 100 followers, posts a week', () => {
    expect(
      benchmark({
        username: 'rival',
        followersCount: 2000,
        mediaCount: 300,
        posts: [
          { likes: 100, comments: 10, timestamp: '2026-12-01T10:00:00+0000' },
          { likes: null, comments: 6, timestamp: '2026-12-08T10:00:00+0000' },
          { likes: 60, comments: 2, timestamp: '2026-12-15T10:00:00+0000' },
        ],
      }),
    ).toEqual({
      username: 'rival',
      name: null,
      followers: 2000,
      posts: 300,
      avgLikes: 80,
      avgComments: 6,
      engagementRate: 4.3,
      postsPerWeek: 1,
    });
  });
  it('cleans hashtags and usernames', () => {
    expect(cleanHashtag(' #SuratFood ')).toBe('suratfood');
    expect(cleanHashtag('ગુજરાતી_ફૂડ')).toBe('ગુજરાતી_ફૂડ');
    expect(cleanHashtag('two words')).toBeNull();
    expect(cleanUsernames(['@Rival.Cakes', 'rival.cakes', 'bad name', 'x'.repeat(31)])).toEqual(['rival.cakes']);
  });
  it('counts hashtags used with the searched one, once per post', () => {
    expect(
      relatedHashtags(
        [
          { likes: 1, comments: 0, caption: '#food #Surat #surat #cake' },
          { likes: 1, comments: 0, caption: '#surat' },
        ],
        'food',
      ),
    ).toEqual([
      { tag: 'surat', posts: 2 },
      { tag: 'cake', posts: 1 },
    ]);
  });
});

describe('SocialGrowthService', () => {
  let ds: DataSource;
  let account: SocialAccount;
  let meta: MetaGraphService;
  let service: SocialGrowthService;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SocialAccount, SocialPost, SocialCommentRule, SocialCommentLog, SocialMessage, SocialHashtagSearch],
    });
    await ds.initialize();
    const qr = ds.createQueryRunner();
    for (const m of [
      new AddSocialAutomation1788600000000(),
      new AddSocialMessages1789400000000(),
      new AddSocialAccountAiAutoReply1789600000000(),
      new AddSocialAccountSafety1791200000000(),
      new AddSocialReports1791400000000(),
      new AddSocialContentPlans1791500000000(),
      new AddSocialPostApproval1791600000000(),
      new AddSocialPostRecovery1792400000000(),
      new AddSocialCommentAgent1791800000000(),
      new AddSocialHashtagSearches1792000000000(),
      new AddSocialHashtagSearches1792000000000(), // idempotent
    ])
      await m.up(qr);
    account = await ds.getRepository(SocialAccount).save({
      businessId: 'b',
      platform: 'instagram',
      accountName: 'Cakes',
      accountId: '1784',
      accessToken: 'mock_token',
      metadata: '{}',
      contentProfile: JSON.stringify({ competitors: ['rival.cakes', 'private.one'] }),
    });
    meta = new MetaGraphService();
    service = new SocialGrowthService(ds.getRepository(SocialAccount), ds.getRepository(SocialHashtagSearch), meta);
  });

  afterEach(() => ds.destroy());

  it('benchmarks each saved competitor; one that fails shows its error', async () => {
    jest
      .spyOn(meta, 'businessDiscovery')
      .mockImplementation((_id, username) =>
        username === 'private.one'
          ? Promise.reject(new Error('Cannot find User'))
          : Promise.resolve({ username, followersCount: 500, mediaCount: 20, posts: [] }),
      );
    const { competitors } = await service.competitors('b', account.id);
    expect(competitors).toEqual([
      expect.objectContaining({ username: 'rival.cakes', followers: 500, error: null }),
      { username: 'private.one', error: 'Cannot find User' },
    ]);
    await expect(service.competitors('other', account.id)).rejects.toThrow('Account not found');
  });

  it('allows 30 different hashtags per 7 days; repeats are free; a slot frees after 7 days', async () => {
    const lookup = jest.spyOn(meta, 'hashtagTopMedia');
    const t0 = new Date('2026-12-01T10:00:00Z');
    for (let i = 0; i < 30; i++) await service.hashtag('b', account.id, `tag${i}`, t0);
    expect((await service.hashtagUsage('b', account.id, t0)).used).toBe(30);

    await expect(service.hashtag('b', account.id, '#new', t0)).rejects.toThrow('30 different hashtags');
    expect(lookup).toHaveBeenCalledTimes(30);

    // A repeat inside the week: no new slot, and the known hashtag id is reused.
    const again = await service.hashtag('b', account.id, '#TAG3', new Date('2026-12-05T10:00:00Z'));
    expect(again.hashtag).toBe('tag3');
    expect(lookup).toHaveBeenLastCalledWith('1784', 'tag3', 'mock_token', '17843000000000000');
    expect((await service.hashtagUsage('b', account.id, new Date('2026-12-05T10:00:00Z'))).used).toBe(30);

    // Seven days after the first searches, the slots are free again.
    const later = new Date('2026-12-08T10:00:01Z');
    expect(await service.hashtag('b', account.id, 'new', later)).toMatchObject({ hashtag: 'new' });
    expect((await service.hashtagUsage('b', account.id, later)).used).toBe(1);
  });

  it('looks up any public username, and says why a personal or private one fails', async () => {
    const found = await service.instagramPosts('b', account.id, '@Rival.Cakes', 2);
    expect(found).toMatchObject({ username: 'rival.cakes', complete: true });
    expect(found.posts).toHaveLength(2);
    await expect(service.instagramPosts('b', account.id, 'bad name')).rejects.toThrow('Enter one Instagram username');
    await expect(service.instagramPosts('other', account.id, 'rival')).rejects.toThrow('Account not found');
    jest.spyOn(meta, 'businessDiscoveryPosts').mockRejectedValue(new Error('Invalid user id'));
    await expect(service.instagramPosts('b', account.id, 'me.personal')).rejects.toThrow(
      'personal, private or age-restricted',
    );
  });

  it('writes posts as CSV with formula-safe captions', () => {
    const post = {
      id: '1',
      caption: '=HYPERLINK("x")',
      mediaType: 'IMAGE',
      mediaProductType: 'FEED',
      mediaUrl: null,
      permalink: 'https://instagram.com/p/1',
      timestamp: '2026-12-01T10:00:00+0000',
      likeCount: null,
      commentsCount: 3,
      children: [],
    };
    expect(postsCsv('rival', [post]).split('\n')).toEqual([
      'username,post_id,media_type,caption,like_count,comments_count,timestamp,permalink,media_url',
      '"rival","1","IMAGE","\'=HYPERLINK(""x"")",,3,"2026-12-01T10:00:00+0000","https://instagram.com/p/1",',
    ]);
  });

  it('zips JSON, CSV and every photo; a failed download is listed, not fatal', async () => {
    (loadRemoteMediaBuffer as jest.Mock).mockImplementation((url: string) =>
      url.includes('bad')
        ? Promise.reject(new Error('HTTP 403'))
        : Promise.resolve({ data: Buffer.from(url), mimetype: 'image/jpeg' }),
    );
    const base = { caption: null, mediaType: 'IMAGE', mediaProductType: 'FEED', likeCount: 1, commentsCount: 0 };
    const found = {
      ...(await service.instagramPosts('b', account.id, 'rival', 1)),
      posts: [
        {
          ...base,
          id: 'p1',
          mediaUrl: 'https://cdn/p1.jpg',
          permalink: 'L1',
          timestamp: '2026-12-01T00:00:00Z',
          children: [],
        },
        {
          ...base,
          id: 'p2',
          mediaType: 'CAROUSEL_ALBUM',
          mediaUrl: null,
          permalink: 'L2',
          timestamp: null,
          children: [
            { id: 'c1', mediaType: 'IMAGE', mediaUrl: 'https://cdn/c1.jpg' },
            { id: 'c2', mediaType: 'IMAGE', mediaUrl: 'https://cdn/bad.jpg' },
          ],
        },
      ],
    };
    const out = new PassThrough();
    const chunks: Buffer[] = [];
    out.on('data', (c: Buffer) => chunks.push(c));
    const ended = new Promise(r => out.on('end', r));
    await service.writePostsZip(found, out);
    await ended;
    const zip = new AdmZip(Buffer.concat(chunks));
    expect(zip.getEntries().map(e => e.entryName)).toEqual([
      'rival/rival_posts.json',
      'rival/rival_posts.csv',
      'rival/media/0001_2026-12-01_p1.jpg',
      'rival/media/0002_undated_p2_1.jpg',
      'rival/errors.txt',
    ]);
    expect(zip.readAsText('rival/errors.txt')).toBe('L2: HTTP 403');
  });

  it('says plainly that Instagram Login accounts cannot use these APIs', async () => {
    await ds.getRepository(SocialAccount).update(account.id, { accessToken: 'IGQWRtoken' });
    await expect(service.hashtag('b', account.id, 'food')).rejects.toThrow('Facebook Login');
    const { competitors } = await service.competitors('b', account.id);
    expect(competitors[0].error).toMatch('Facebook Login');
  });
});

describe('deleting a lead on request', () => {
  it.each([
    ['ig', 'instagram'],
    ['fb', 'facebook'],
    ['tg', 'telegram'],
    ['yt', 'youtube'],
    ['x', 'x'],
    ['li', 'linkedin'],
  ] as const)('removes the lead and that %s chat (DM details and messages), nothing else', async (prefix, platform) => {
    const ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Lead, Agent, Business, WorkflowRun, SocialAccount, SocialMessage, SocialDmThread],
      synchronize: true,
    });
    await ds.initialize();
    const leads = ds.getRepository(Lead);
    const msgs = ds.getRepository(SocialMessage);
    const threads = ds.getRepository(SocialDmThread);
    const service = new LeadService(leads, ds.getRepository(Agent));
    const { lead } = await service.captureInboundLead({
      businessId: 'b',
      sessionId: 'acc1',
      chatId: `${prefix}:cust`,
      source: platform,
    });
    const { lead: other } = await service.captureInboundLead({
      businessId: 'b',
      sessionId: 'acc1',
      chatId: `${prefix}:cust2`,
      source: platform,
    });
    for (const threadId of ['cust', 'cust2']) {
      await msgs.save({
        businessId: 'b',
        accountId: 'acc1',
        platform,
        threadId,
        direction: 'in',
        text: 'hi',
      });
      await threads.save({ businessId: 'b', accountId: 'acc1', threadId, leadPhone: '9876543210' });
    }
    // This customer said stop: deleting another lead of theirs later must not make the bot write again.
    await threads.update({ threadId: 'cust2' }, { mode: 'stopped', reason: 'stop', requirement: 'a cake' });

    await expect(service.deleteLead(lead.id, 'other-business')).rejects.toThrow('Lead not found');
    expect(await service.deleteLead(lead.id, 'b')).toEqual({ deleted: true });

    expect(await leads.findOneBy({ id: lead.id })).toBeNull();
    expect(await msgs.countBy({ threadId: 'cust' })).toBe(0);
    expect(await threads.countBy({ threadId: 'cust' })).toBe(0);
    expect(await leads.findOneBy({ id: other.id })).not.toBeNull();
    expect(await msgs.countBy({ threadId: 'cust2' })).toBe(1);
    expect(await threads.countBy({ threadId: 'cust2' })).toBe(1);

    await service.deleteLead(other.id, 'b');
    expect(await msgs.count()).toBe(0);
    expect(await threads.find()).toEqual([
      expect.objectContaining({ mode: 'stopped', reason: null, leadPhone: null, requirement: null }),
    ]);
    await ds.destroy();
  });
});
