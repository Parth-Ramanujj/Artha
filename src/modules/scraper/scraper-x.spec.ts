import { ForbiddenException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { REQUIRED_ROLE_KEY } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import type { SocialAccount } from '../social-automation/entities/social-automation.entity';
import { assertMayUseX, ScraperController } from './scraper.controller';
import { ScraperXService, xTarget } from './scraper-x.service';

const USER = {
  id: '12',
  username: 'padosi',
  name: 'Padosi &amp; Co',
  description: 'Insurance',
  verified: true,
  protected: false,
  profile_image_url: 'https://pbs.twimg.com/a.jpg',
  created_at: '2020-01-01T00:00:00.000Z',
  entities: { url: { urls: [{ expanded_url: 'https://padosiagent.com' }] } },
  public_metrics: { followers_count: 5, following_count: 2, tweet_count: 9 },
};

describe('xTarget', () => {
  it.each([
    ['@padosi', { name: 'padosi' }],
    [' padosi ', { name: 'padosi' }],
    ['https://x.com/padosi?s=21', { name: 'padosi' }],
    ['twitter.com/padosi/followers', { name: 'padosi' }],
    ['https://x.com/padosi/status/1234567890/photo/1', { name: 'padosi', post: '1234567890' }],
    ['https://x.com/i/web/status/77', { name: undefined, post: '77' }],
  ])('reads %s', (text, target) => expect(xTarget(text)).toEqual(target));

  it.each([
    '',
    '@',
    'term insurance',
    'https://x.com/',
    'https://x.com/search?q=a',
    'https://example.com/padosi',
    '../x',
  ])('finds no account in %j', text => expect(xTarget(text)).toBeNull());
});

describe('who may read X', () => {
  it('is the super admin, never a key of a customer, whatever its role and features', () => {
    for (const method of ['x', 'xAccounts'] as const)
      expect(
        Reflect.getMetadata(
          REQUIRED_ROLE_KEY,
          Object.getOwnPropertyDescriptor(ScraperController.prototype, method)?.value as object,
        ),
      ).toBe(ApiKeyRole.ADMIN);
    expect(() => assertMayUseX({ businessId: null } as ApiKey)).not.toThrow();
    for (const allowedFeatures of [null, ['scraping', 'socialAutomation'], ['/scraping', '/social-automation']])
      expect(() => assertMayUseX({ businessId: 'b1', allowedFeatures } as ApiKey)).toThrow(ForbiddenException);
  });
});

describe('ScraperXService', () => {
  const keys = { apiKey: 'k', apiSecret: 's', accessToken: 't', accessTokenSecret: 'ts' };
  const findOne = jest.fn();
  const service = new ScraperXService({ findOne } as unknown as Repository<SocialAccount>);
  const answer = (status: number, body: unknown) =>
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status }));
  const asked = (spy: jest.SpyInstance) => new URL(String((spy.mock.calls[0] as unknown[])[0]));
  const get = (kind: string, q: string, more = {}) => service.get('biz', kind, { account: 'a1', q, ...more });
  beforeEach(() => findOne.mockResolvedValue({ id: 'a1', accessToken: JSON.stringify(keys) }));
  afterEach(() => jest.restoreAllMocks());

  it('reads a profile with the keys of the own business only', async () => {
    const spy = answer(200, { data: USER });
    await expect(get('profile', 'https://x.com/padosi')).resolves.toEqual({
      profile: {
        id: '12',
        username: 'padosi',
        name: 'Padosi & Co',
        link: 'https://x.com/padosi',
        bio: 'Insurance',
        location: null,
        website: 'https://padosiagent.com',
        picture: 'https://pbs.twimg.com/a.jpg',
        verified: true,
        is_private: false,
        followers: 5,
        following: 2,
        posts: 9,
        created_at: '2020-01-01T00:00:00.000Z',
      },
    });
    expect(asked(spy).pathname).toBe('/2/users/by/username/padosi');
    expect((findOne.mock.calls[0] as [{ where: unknown }])[0].where).toEqual({
      id: 'a1',
      businessId: 'biz',
      platform: 'x',
    });
  });

  it('asks for as many people as chosen, and never for more posts than X gives', async () => {
    let spy = answer(200, { data: [USER], meta: { next_token: 'n2' } });
    await expect(get('followers', '12', { count: 1000, cursor: 'n1' })).resolves.toMatchObject({
      people: [{ username: 'padosi' }],
      next_cursor: 'n2',
    });
    expect(asked(spy).pathname).toBe('/2/users/12/followers');
    expect(asked(spy).searchParams.get('max_results')).toBe('1000');
    expect(asked(spy).searchParams.get('pagination_token')).toBe('n1');
    jest.restoreAllMocks();
    spy = answer(200, { meta: { result_count: 0 } });
    await expect(get('posts', '12', { count: 1000 })).resolves.toEqual({ posts: [], next_cursor: null });
    expect(asked(spy).searchParams.get('max_results')).toBe('100');
  });

  it('searches words without reposts, or the replies to a post, and names who wrote each', async () => {
    let spy = answer(200, {
      data: [
        {
          id: '99',
          author_id: '12',
          text: 'short…',
          note_tweet: { text: 'the whole long post &lt;3' },
          created_at: '2026-12-20T00:00:00.000Z',
          public_metrics: { impression_count: 7, like_count: 3, reply_count: 1, retweet_count: 0 },
        },
      ],
      includes: { users: [USER] },
    });
    await expect(get('search', 'health OR term')).resolves.toEqual({
      posts: [
        {
          id: '99',
          link: 'https://x.com/i/status/99',
          text: 'the whole long post <3',
          created_at: '2026-12-20T00:00:00.000Z',
          views: 7,
          likes: 3,
          replies: 1,
          reposts: 0,
          author: { username: 'padosi', name: 'Padosi & Co' },
        },
      ],
      next_cursor: null,
    });
    expect(asked(spy).searchParams.get('query')).toBe('(health OR term) -is:retweet');
    // Signed as %20: a "+" would not match the signature.
    expect(asked(spy).search).toContain('%28health%20OR%20term%29%20-is%3Aretweet');
    jest.restoreAllMocks();
    spy = answer(200, {});
    await get('search', 'https://x.com/padosi/status/55');
    expect(asked(spy).searchParams.get('query')).toBe('conversation_id:55 OR in_reply_to_tweet_id:55');
  });

  it('asks X nothing, so nothing is charged, for a wrong question', async () => {
    const spy = answer(200, {});
    await expect(get('likes', '12')).rejects.toMatchObject({ status: 400 });
    await expect(get('profile', 'term insurance')).rejects.toMatchObject({ status: 400 });
    await expect(get('followers', '../me')).rejects.toMatchObject({ status: 400 });
    await expect(get('search', '  ')).rejects.toMatchObject({ status: 400 });
    findOne.mockResolvedValue(null);
    await expect(get('profile', '@padosi')).rejects.toMatchObject({ status: 404 });
    expect(spy).not.toHaveBeenCalled();
  });

  it.each([
    [200, { errors: [{ detail: 'Could not find user with username: [x].' }] }, 404, /Could not find user/],
    [401, { title: 'Unauthorized' }, 400, /new keys/],
    [402, { title: 'CreditsDepleted' }, 400, /no credit left/],
    [403, { detail: 'Not enrolled' }, 400, /Not enrolled/],
    [429, { detail: 'Too Many Requests' }, 503, /15 minutes/],
    [500, {}, 503, /later/],
  ])('explains X answering %i', async (status, body, code, words) => {
    answer(status, body);
    const err: unknown = await get('profile', '@padosi').catch((e: unknown) => e);
    expect(err).toMatchObject({ status: code });
    expect((err as Error).message).toMatch(words);
  });

  it('says when X does not answer', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    await expect(get('profile', '@padosi')).rejects.toMatchObject({ status: 503 });
  });
});
