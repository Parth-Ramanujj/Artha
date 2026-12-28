import { createHmac } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Repository } from 'typeorm';
import { REQUIRED_ROLE_KEY } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import type { Integration } from '../integrations/entities/integration.entity';
import { assertMayUseMeta, ScraperController } from './scraper.controller';
import { facebookPage, ScraperFacebookService } from './scraper-facebook.service';
import { ScraperThreadsService, threadsName } from './scraper-threads.service';
import { ThreadsLoginController } from './threads-login.controller';

const DAY = 86_400_000;
const KEYS = [
  'META_RESEARCH_APP_ID',
  'META_RESEARCH_APP_SECRET',
  'THREADS_APP_ID',
  'THREADS_APP_SECRET',
  'SERPAPI_API_KEY',
] as const;
const before = { ...process.env };
beforeEach(() => KEYS.forEach(k => (process.env[k] = `test-${k}`)));
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  for (const k of KEYS) {
    if (before[k] === undefined) delete process.env[k];
    else process.env[k] = before[k];
  }
});

/** Answers each question to Meta in turn, the last one for all that follow. */
const answers = (...bodies: Array<[number, unknown]>) => {
  const spy = jest.spyOn(global, 'fetch');
  bodies.forEach(([status, body], i) => {
    const reply = () => Promise.resolve(new Response(JSON.stringify(body), { status }));
    if (i < bodies.length - 1) spy.mockImplementationOnce(reply);
    else spy.mockImplementation(reply);
  });
  return spy;
};
const asked = (spy: jest.SpyInstance, i = 0) => new URL(String((spy.mock.calls[i] as unknown[])[0]));
const failure = (work: Promise<unknown>) =>
  work.then(
    () => ({ status: 200, message: '' }),
    (e: { status: number; message: string }) => e,
  );

describe('who may use Facebook and Threads', () => {
  it('is the super admin, never a key of a customer', () => {
    for (const method of ['facebook', 'threads', 'threadsAccount', 'threadsConnect', 'threadsDisconnect'])
      expect(
        Reflect.getMetadata(
          REQUIRED_ROLE_KEY,
          Object.getOwnPropertyDescriptor(ScraperController.prototype, method)?.value as object,
        ),
      ).toBe(ApiKeyRole.ADMIN);
    expect(() => assertMayUseMeta({ businessId: null } as ApiKey)).not.toThrow();
    expect(() => assertMayUseMeta({ businessId: 'b1' } as ApiKey)).toThrow(ForbiddenException);
  });
});

describe('facebookPage and threadsName', () => {
  it.each([
    ['@Meta', 'Meta'],
    ['https://www.facebook.com/Meta/?ref=x', 'Meta'],
    ['m.facebook.com/padosi.agent/posts/123', 'padosi.agent'],
    ['https://www.facebook.com/profile.php?id=61550000000001', '61550000000001'],
    ['https://www.facebook.com/p/Padosi-Agent-61550000000001/', '61550000000001'],
    ['https://www.facebook.com/Padosi-Agent-105000000000001', '105000000000001'],
    ['https://www.facebook.com/pages/category/Agent/105000000000001', '105000000000001'],
    ['105000000000001', '105000000000001'],
  ])('reads the Page in %s', (text, page) => expect(facebookPage(text)).toBe(page));

  it.each([
    '',
    '..',
    'me',
    '../me',
    'health insurance',
    'https://facebook.com/',
    'https://facebook.com/groups/1',
    'https://x.com/a',
  ])('finds no Page in %j', text => expect(facebookPage(text)).toBeNull());

  it('reads a Threads name, and nothing else', () => {
    for (const text of ['@pa.dosi_1', 'pa.dosi_1', 'https://www.threads.net/@pa.dosi_1/post/abc?x=1'])
      expect(threadsName(text)).toBe('pa.dosi_1');
    for (const text of ['', '..', 'health insurance', 'https://threads.com/search', 'https://x.com/@a'])
      expect(threadsName(text)).toBeNull();
  });
});

describe('ScraperFacebookService', () => {
  const service = new ScraperFacebookService();

  it('reads a Page as the app itself', async () => {
    const spy = answers([
      200,
      {
        id: '105',
        name: 'Padosi',
        username: 'padosi',
        fan_count: 4,
        followers_count: 0,
        picture: { data: { url: 'https://scontent.xx.fbcdn.net/a.jpg' } },
      },
    ]);
    await expect(service.get('page', 'facebook.com/padosi')).resolves.toEqual({
      page: {
        id: '105',
        name: 'Padosi',
        username: 'padosi',
        link: 'https://www.facebook.com/105',
        about: null,
        category: null,
        website: null,
        picture: 'https://scontent.xx.fbcdn.net/a.jpg',
        followers: 0,
        likes: 4,
      },
    });
    expect(asked(spy).pathname).toMatch(/^\/v\d+\.0\/padosi$/);
    expect(asked(spy).searchParams.get('access_token')).toBe('test-META_RESEARCH_APP_ID|test-META_RESEARCH_APP_SECRET');
  });

  it('tells the posts of the Page from those of visitors, and gives the next page only when there is one', async () => {
    const post = {
      id: '105_1',
      message: 'Hello',
      created_time: '2026-12-20T00:00:00+0000',
      permalink_url: 'https://www.facebook.com/105/posts/1',
      from: { id: '105' },
      shares: { count: 2 },
      reactions: { data: [], summary: { total_count: 9 } },
      comments: { data: [], summary: { total_count: 0 } },
    };
    const paging = { cursors: { after: 'n2' }, next: 'https://graph.facebook.com/…' };
    const spy = answers(
      [200, { data: [post, { id: '105_2' }], paging }],
      [200, { data: [], paging: { cursors: { after: 'n3' } } }],
    );
    await expect(service.get('posts', '105', 'n1')).resolves.toEqual({
      posts: [
        {
          id: '105_1',
          link: 'https://www.facebook.com/105/posts/1',
          text: 'Hello',
          created_at: '2026-12-20T00:00:00+0000',
          by_page: true,
          reactions: 9,
          comments: 0,
          shares: 2,
        },
        {
          id: '105_2',
          link: null,
          text: null,
          created_at: null,
          by_page: false,
          reactions: null,
          comments: null,
          shares: 0,
        },
      ],
      next_cursor: 'n2',
    });
    expect(asked(spy).searchParams.get('after')).toBe('n1');
    await expect(service.get('comments', '105_1')).resolves.toEqual({ comments: [], next_cursor: null });
    expect(asked(spy, 1).pathname).toMatch(/\/105_1\/comments$/);
    // Meta does not give who commented, so it is not asked for either.
    expect(asked(spy, 1).searchParams.get('fields')).not.toContain('from');
  });

  it('finds Pages by the words typed', async () => {
    const spy = answers([200, { data: [{ id: '1', name: 'City Hospital', link: 'https://www.facebook.com/city' }] }]);
    await expect(service.get('search', ' hospital surat ')).resolves.toMatchObject({
      pages: [{ id: '1', name: 'City Hospital', link: 'https://www.facebook.com/city' }],
      next_cursor: null,
    });
    expect(asked(spy).pathname).toMatch(/\/pages\/search$/);
    expect(asked(spy).searchParams.get('q')).toBe('hospital surat');
  });

  it('asks Facebook nothing for a wrong question', async () => {
    const spy = answers([200, {}]);
    for (const [kind, q] of [
      ['groups', 'a'],
      ['page', 'https://facebook.com/groups/1'],
      ['posts', '../me'],
      ['posts', '105/insights'],
      ['comments', '105'],
    ])
      await expect(service.get(kind, q)).rejects.toMatchObject({ status: 400 });
    delete process.env.META_RESEARCH_APP_SECRET;
    await expect(service.get('page', 'Meta')).rejects.toMatchObject({ status: 503 });
    expect(spy).not.toHaveBeenCalled();
  });

  it.each([
    [400, { code: 190, message: 'Malformed access token SECRET' }, 400, /META_RESEARCH_APP_ID/],
    [400, { code: 10, message: 'requires Page Public Content Access' }, 400, /not allowed.*Page Public Content Access/],
    [400, { code: 803, message: 'Some of the aliases' }, 404, /not be public/],
    [400, { code: 100, error_subcode: 33, message: 'Unsupported get request' }, 404, /not be public/],
    [400, { code: 4, message: 'Application request limit reached' }, 429, /wait/],
    [500, { code: 1, message: 'An unknown error' }, 502, /later/],
    [400, { code: 100, message: 'Invalid parameter' }, 400, /Invalid parameter/],
  ])('explains Facebook answering %i %j', async (status, error, code, words) => {
    answers([status, { error }]);
    const err = await failure(service.get('page', 'Meta'));
    expect(err).toMatchObject({ status: code });
    expect(err.message).toMatch(words);
    expect(err.message).not.toMatch(/token SECRET/);
  });
});

describe('ads of an account', () => {
  const ad = (id: string, page_id: string, page_name: string, more: object = {}) => ({
    ad_archive_id: id,
    details_link: `https://www.facebook.com/ads/library/?id=${id}`,
    start_date: '2026-11-16',
    publisher_platforms: ['facebook', 'instagram'],
    page_id,
    page_name,
    page_profile_link: `https://www.facebook.com/${page_id}/`,
    page_likes: 10,
    ...more,
  });
  const ads = (q: string, cursor?: string) => new ScraperFacebookService().get('ads', q, cursor);

  it('finds the account by its name, then brings only its ads', async () => {
    const spy = answers(
      [
        200,
        {
          ads: [
            ad('1', '900001', 'Some Agent'),
            ad('2', '900002', 'PolicyBazaar', { page_likes: 5 }),
            ad('3', '900003', 'Policybazaar', { page_likes: 353_600 }),
          ],
        },
      ],
      [
        200,
        {
          ads: [
            ad('4', '900003', 'Policybazaar', {
              collation_count: 5,
              title: 'Term plan',
              body: 'Buy now',
              images: [{ original_image: 'https://x.fbcdn.net/big.jpg', resized_image: 'https://x.fbcdn.net/600.jpg' }],
            }),
          ],
          serpapi_pagination: { next_page_token: 'more' },
        },
      ],
    );
    const found = await ads(' Policy Bazaar ');
    expect(found).toMatchObject({
      account: { id: '900003', name: 'Policybazaar' },
      ads: [
        {
          id: '4',
          account: 'Policybazaar',
          platforms: 'facebook, instagram',
          copies: 5,
          text: 'Buy now',
          picture: 'https://x.fbcdn.net/600.jpg',
          video: null,
        },
      ],
      next_cursor: 'more',
    });
    expect(asked(spy).origin + asked(spy).pathname).toBe('https://serpapi.com/search.json');
    expect(Object.fromEntries(asked(spy).searchParams)).toEqual({
      engine: 'meta_ad_library',
      country: 'IN',
      q: 'Policy Bazaar',
      search_type: 'keyword_exact_phrase',
      api_key: 'test-SERPAPI_API_KEY',
    });
    expect(asked(spy, 1).searchParams.get('page_id')).toBe('900003');
    expect(asked(spy, 1).searchParams.has('q')).toBe(false);
  });

  it('knows the account from the name in its link too', async () => {
    const spy = answers([
      200,
      { ads: [ad('1', '900009', 'LIC India', { page_profile_link: 'https://www.facebook.com/LICIndiaForever/' })] },
    ]);
    await ads('https://www.facebook.com/LICIndiaForever/about');
    expect(asked(spy).searchParams.get('q')).toBe('LICIndiaForever');
    expect(asked(spy, 1).searchParams.get('page_id')).toBe('900009');
  });

  it('shows the ads of everybody, with one search, when no advertiser has the name', async () => {
    const spy = answers([200, { ads: [ad('1', '900001', 'Some Agent')] }]);
    expect(await ads('health insurance')).toMatchObject({ account: null, ads: [{ account: 'Some Agent' }] });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('asks once for a number, and once for each next page', async () => {
    const spy = answers([200, { ads: [ad('1', '900003', 'Policybazaar')] }]);
    expect(await ads('900003', 'more')).toMatchObject({ account: null, next_cursor: null });
    await ads('Policybazaar', 'more');
    expect(spy).toHaveBeenCalledTimes(2);
    expect(asked(spy).searchParams.get('next_page_token')).toBe('more');
    expect(asked(spy, 1).searchParams.get('q')).toBe('Policybazaar');
  });

  it('takes the picture, video and text from the cards of an ad with several', async () => {
    const cards = [{ title: 'Milk 500 g', body: 'Fresh', resized_image: 'https://x/1.jpg' }, { title: 'Tea' }];
    const video = {
      video_sd: 'https://x/sd.mp4',
      video_hd: 'https://x/hd.mp4',
      video_preview_image: 'https://x/p.jpg',
    };
    answers([
      200,
      {
        ads: [
          ad('1', '900001', 'Shop', { title: '{{product.name}}', body: 'Order today', cards }),
          ad('2', '900001', 'Shop', { videos: [video] }),
          ad('3', '900001', 'A Creator', { branded_content: { page_name: 'Shop' } }),
        ],
      },
    ]);
    expect(await ads('900001')).toMatchObject({
      ads: [
        { title: 'Milk 500 g', text: 'Order today', picture: 'https://x/1.jpg', video: null, copies: 1 },
        { picture: 'https://x/p.jpg', video: 'https://x/sd.mp4', text: null },
        { picture: null, video: null, text: null, account: 'A Creator', partner: 'Shop' },
      ],
    });
  });

  it('has an empty list when nothing is found', async () => {
    answers([200, { error: "Meta Ad Library hasn't returned any results for this query." }]);
    expect(await ads('zzqq')).toEqual({ account: null, ads: [], next_cursor: null });
  });

  it.each([
    [401, 'Invalid API key. test-SERPAPI_API_KEY', 503, /SERPAPI_API_KEY on the server/],
    [429, 'Your account has run out of searches.', 429, /used up/],
    [400, 'Unsupported `country`', 503, /could not read/],
    [200, 'Something broke', 503, /could not read/],
  ])('explains SerpApi answering %i "%s"', async (status, error, code, message) => {
    answers([status, { error }]);
    const e = await failure(ads('Policybazaar'));
    expect(e).toMatchObject({ status: code });
    expect(e.message).toMatch(message);
    expect(e.message).not.toContain('test-SERPAPI_API_KEY');
  });

  it('says what is missing without a key, and refuses a link that is no account', async () => {
    const spy = answers([200, {}]);
    expect(await failure(ads('https://www.facebook.com/groups/1'))).toMatchObject({ status: 400 });
    delete process.env.SERPAPI_API_KEY;
    expect(await failure(ads('Policybazaar'))).toMatchObject({ status: 503 });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('ScraperThreadsService', () => {
  let rows: Integration[];
  /** The connections table, as far as the service uses it. */
  const repo = {
    findOne: ({ where }: { where: { businessId: string; type: string } }) =>
      Promise.resolve(rows.find(r => r.businessId === where.businessId && r.type === where.type) ?? null),
    find: ({ where }: { where: { type: string } }) => Promise.resolve(rows.filter(r => r.type === where.type)),
    create: (row: Integration) => row,
    save: (row: Integration) => {
      rows = [...rows.filter(r => r.id !== (row.id ?? 'new')), { ...row, id: row.id ?? 'new' }];
      return Promise.resolve(row);
    },
    remove: (gone: Integration[]) => Promise.resolve(void (rows = rows.filter(r => !gone.includes(r)))),
    delete: ({ businessId, type }: { businessId: string; type: string }) =>
      Promise.resolve(void (rows = rows.filter(r => r.businessId !== businessId || r.type !== type))),
  };
  const service = new ScraperThreadsService(repo as unknown as Repository<Integration>);
  const login = (businessId: string, days = 50, userId = '17841405793187218') =>
    ({
      id: `row-${businessId}`,
      businessId,
      type: 'threads',
      config: { accessToken: `token-${businessId}`, expiresAt: new Date(Date.now() + days * DAY).toISOString() },
      metadata: { userId },
    }) as unknown as Integration;
  beforeEach(() => {
    rows = [];
  });

  const signIn = () => service.connectUrl('biz', 'https://artha.test/api/threads-login/callback', 'https://artha.test');
  const goodSignIn = () =>
    answers(
      [200, { access_token: 'short', user_id: 1 }],
      [200, { access_token: 'long', expires_in: 5_184_000 }],
      [200, { id: '17841405793187218', username: 'padosi' }],
    );

  it('connects a Threads account once per sign-in, and keeps one login per business', async () => {
    const { url, state } = signIn();
    expect(url).toContain('https://threads.com/oauth/authorize?');
    expect(new URL(url).searchParams.get('scope')).toBe(
      'threads_basic,threads_keyword_search,threads_profile_discovery',
    );
    const spy = goodSignIn();
    await expect(service.finish('code', state)).resolves.toEqual({ returnTo: 'https://artha.test' });
    expect(((spy.mock.calls[0] as unknown[])[1] as { body: URLSearchParams }).body.get('redirect_uri')).toBe(
      'https://artha.test/api/threads-login/callback',
    );
    expect(rows).toMatchObject([
      {
        businessId: 'biz',
        type: 'threads',
        config: { accessToken: 'long' },
        metadata: { userId: '17841405793187218' },
      },
    ]);
    await expect(service.finish('code', state)).rejects.toMatchObject({ status: 400 });
    await expect(service.finish('code', 'made-up')).rejects.toMatchObject({ status: 400 });

    jest.restoreAllMocks();
    goodSignIn();
    await service.finish('code', signIn().state);
    expect(rows).toHaveLength(1);
  });

  it('does not finish a sign-in that took too long', async () => {
    const { state } = signIn();
    const spy = goodSignIn();
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000);
    await expect(service.finish('code', state)).rejects.toMatchObject({ status: 400 });
    expect(spy).not.toHaveBeenCalled();
  });

  it('reads with the login of the own business only', async () => {
    rows = [login('biz'), login('other')];
    const post = { text: 'hi', is_quote_post: false };
    const spy = answers([
      200,
      {
        data: [
          { ...post, id: '1', username: 'a' },
          { ...post, id: '2', username: 'b' },
        ],
      },
    ]);
    await expect(service.get('biz', 'search', ' term insurance ')).resolves.toMatchObject({
      posts: [
        { id: '1', link: null, text: 'hi', created_at: null, username: 'a', media: null, is_quote: false },
        { id: '2', username: 'b' },
      ],
      next_cursor: null,
      from_web: false,
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(asked(spy).pathname).toBe('/v1.0/keyword_search');
    expect(asked(spy).searchParams.get('q')).toBe('term insurance');
    expect(asked(spy).searchParams.get('access_token')).toBe('token-biz');
    await expect(service.get('third', 'search', 'a')).rejects.toMatchObject({ status: 404 });
  });

  /** Threads' answer to a word search, then the web search's. */
  const searchAnswers = (threads: [number, unknown], web: string, webStatus = 200) => {
    const spy = answers(threads);
    const rpc = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: web }] } });
    const meta = spy.getMockImplementation()!;
    return spy.mockImplementation((url, init) =>
      (url as string | URL).toString().includes('mcp.exa.ai')
        ? Promise.resolve(new Response(`event: message\ndata: ${rpc}\n`, { status: webStatus }))
        : meta(url, init),
    );
  };
  const hit = (url: string, text: string) => `Title: ${text}\nURL: ${url}\nPublished: N/A\nHighlights:\n${text}\n`;
  const WEB = [
    hit('https://www.threads.com/@kumar.s/post/DgkpydWEmLi/top-health-insurance', 'Top insurers'),
    hit('https://www.threads.net/@kumar.s/post/DgkpydWEmLi?hl=en', 'Top insurers'),
    hit('https://www.threads.com/@someone', 'A profile'),
    hit('https://threads.com.evil.test/@x/post/DgkpydWEmLj', 'Another site'),
    hit('https://www.threads.com/@padosi/post/DUiTsXqkszQ', 'Our own post'),
  ].join('\n---\n\n');

  it.each([
    ['finds nothing', [200, { data: [] }]],
    ['is not allowed to search', [400, { error: { code: 10, message: 'Application does not have permission' } }]],
  ] as Array<[string, [number, unknown]]>)('adds posts from a web search while Meta %s', async (_, threads) => {
    rows = [login('biz')];
    const spy = searchAnswers(threads, WEB);
    const found = await service.get('biz', 'search', 'health insurance');
    expect(found).toMatchObject({
      posts: [
        {
          id: 'DgkpydWEmLi',
          link: 'https://www.threads.com/@kumar.s/post/DgkpydWEmLi',
          text: 'Top insurers',
          username: 'kumar.s',
        },
        { id: 'DUiTsXqkszQ', username: 'padosi' },
      ],
      next_cursor: null,
      from_web: true,
    });
    // The web search gave 5 December 2026 for this post; its link says the same.
    expect((found as { posts: Array<{ created_at: string }> }).posts[0].created_at).toMatch(/^2026-12-0[45]/);
    // The login's token goes to Threads only.
    expect(JSON.stringify(spy.mock.calls[1])).not.toContain('token-biz');
  });

  it('shows the own posts once, and still when the web search is used up', async () => {
    rows = [login('biz')];
    const own = { id: '9', username: 'padosi', permalink: 'https://www.threads.com/@padosi/post/DUiTsXqkszQ' };
    searchAnswers([200, { data: [own] }], WEB);
    await expect(service.get('biz', 'search', 'a')).resolves.toMatchObject({
      posts: [{ id: '9' }, { id: 'DgkpydWEmLi' }],
    });
    jest.restoreAllMocks();
    searchAnswers([200, { data: [own] }], '', 429);
    await expect(service.get('biz', 'search', 'a')).resolves.toMatchObject({ posts: [{ id: '9' }], from_web: false });
    jest.restoreAllMocks();
    searchAnswers([200, { data: [] }], '', 429);
    await expect(service.get('biz', 'search', 'a')).rejects.toMatchObject({ status: 429 });
    jest.restoreAllMocks();
    searchAnswers([400, { error: { code: 190, message: 'x' } }], hit('https://www.threads.com/@a', 'A profile'));
    await expect(service.get('biz', 'search', 'a')).rejects.toThrow(/login has ended/);
  });

  it('reads a profile and pages through its posts until there are no more', async () => {
    rows = [login('biz')];
    const spy = answers(
      [200, { username: 'meta', name: 'Meta', follower_count: 5, views_count: 7, is_verified: true }],
      [200, { data: [{ id: '1', username: 'meta' }], paging: { cursors: { after: 'n2' } } }],
      [200, { data: [], paging: { cursors: { after: 'n3' } } }],
    );
    await expect(service.get('biz', 'profile', '@meta')).resolves.toMatchObject({
      profile: {
        username: 'meta',
        link: 'https://www.threads.com/@meta',
        verified: true,
        followers: 5,
        week: { views: 7 },
      },
    });
    await expect(service.get('biz', 'posts', 'meta')).resolves.toMatchObject({ next_cursor: 'n2' });
    await expect(service.get('biz', 'posts', 'meta', 'n2')).resolves.toEqual({ posts: [], next_cursor: null });
    expect(asked(spy, 2).searchParams.get('after')).toBe('n2');
  });

  it('renews a login past its half, and goes on with the old one if Threads does not renew it', async () => {
    rows = [login('biz', 20)];
    let spy = answers([200, { access_token: 'fresh', expires_in: 5_184_000 }], [200, { username: 'padosi' }]);
    await expect(service.account('biz')).resolves.toEqual({ username: 'padosi', name: null, picture: null });
    expect(asked(spy).pathname).toBe('/refresh_access_token');
    expect(rows[0].config?.accessToken).toBe('fresh');
    jest.restoreAllMocks();

    rows = [login('biz', 20)];
    spy = answers([500, { error: { code: 2, message: 'x' } }], [200, { username: 'padosi' }]);
    await expect(service.account('biz')).resolves.toMatchObject({ username: 'padosi' });
    expect(asked(spy, 1).searchParams.get('access_token')).toBe('token-biz');
  });

  it('says to connect again when the login has ended', async () => {
    rows = [login('biz')];
    answers([401, { error: { code: 190, message: 'expired' } }]);
    const err = await failure(service.account('biz'));
    // Not 401: the dashboard would log the person out of Artha.
    expect(err).toMatchObject({ status: 400 });
    expect(err.message).toMatch(/Connect Threads again/);
  });

  describe('what Meta sends when a person removes Artha', () => {
    const sign = (body: object, secret = 'test-THREADS_APP_SECRET') => {
      const payload = Buffer.from(JSON.stringify(body)).toString('base64url');
      return `${createHmac('sha256', secret).update(payload).digest('base64url')}.${payload}`;
    };

    it('deletes that person’s login and no other', async () => {
      rows = [login('biz'), login('other', 50, '2')];
      const controller = new ThreadsLoginController(service);
      const req = { headers: { host: 'artha.test', 'x-forwarded-proto': 'https' } } as unknown as Request;
      const said = await controller.delete(sign({ user_id: '17841405793187218' }), req);
      expect(said.confirmation_code).toMatch(/^[0-9a-f]{16}$/);
      expect(said.url).toBe(`https://artha.test/privacy-policy.html?code=${said.confirmation_code}#facebook-threads`);
      expect(rows.map(r => r.businessId)).toEqual(['other']);
    });

    it('deletes nothing for a message Meta did not sign', async () => {
      rows = [login('biz')];
      const good = sign({ user_id: '17841405793187218' });
      const forged = [undefined, '', 'a.b', sign({ user_id: '17841405793187218' }, 'wrong'), `.${good.split('.')[1]}`];
      for (const signed of forged) await expect(service.forget(signed)).rejects.toMatchObject({ status: 400 });
      delete process.env.THREADS_APP_SECRET;
      delete process.env.META_RESEARCH_APP_SECRET;
      await expect(service.forget(sign({ user_id: '17841405793187218' }, ''))).rejects.toMatchObject({ status: 400 });
      expect(rows).toHaveLength(1);
    });
  });

  describe('coming back from Threads', () => {
    const back = async (cookie: string, state: string, code = 'code#_') => {
      const res = { clearCookie: jest.fn(), redirect: jest.fn() };
      const req = { headers: { host: 'artha.test', 'x-forwarded-proto': 'https', cookie } } as unknown as Request;
      await new ThreadsLoginController(service).callback(code, state, undefined, req, res as unknown as Response);
      return String((res.redirect.mock.calls[0] as unknown[])[0]);
    };

    it('finishes in the browser that started it', async () => {
      const spy = goodSignIn();
      const { state } = signIn();
      await expect(back(`a=b; artha_threads_login=${state}`, state)).resolves.toBe('https://artha.test/scraping');
      expect(((spy.mock.calls[0] as unknown[])[1] as { body: URLSearchParams }).body.get('code')).toBe('code');
      expect(rows).toHaveLength(1);
    });

    it('refuses any other browser, and the sign-in still waits for the right one', async () => {
      const spy = goodSignIn();
      const { state } = signIn();
      for (const cookie of ['', 'artha_threads_login=other'])
        await expect(back(cookie, state)).resolves.toMatch(/\/scraping\?threads=Finish/);
      expect(spy).not.toHaveBeenCalled();
      expect(rows).toHaveLength(0);
    });
  });
});
