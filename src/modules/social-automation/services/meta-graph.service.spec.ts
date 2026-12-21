import { createHmac } from 'node:crypto';
import { backoffMs, MetaGraphService, readUsage } from './meta-graph.service';

type Call = { url: string; method: string };

function mockFetch(responses: Record<string, object>): Call[] {
  const calls: Call[] = [];
  global.fetch = jest.fn((input: string, init?: RequestInit) => {
    const url = input;
    calls.push({ url, method: init?.method ?? 'GET' });
    const key = Object.keys(responses).find(k => url.includes(k));
    const body = key ? responses[key] : { error: { message: 'unexpected call' } };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 'error' in body ? 400 : 200 }));
  }) as typeof fetch;
  return calls;
}

describe('MetaGraphService.connectAccount', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('Instagram with a User token: swaps in the Page token and subscribes the Page', async () => {
    const calls = mockFetch({
      '/178?': { id: '178', username: 'shop' },
      '/99?': { access_token: 'PAGE_TOKEN' },
      '/99/subscribed_apps': { success: true },
    });
    const res = await new MetaGraphService().connectAccount('instagram', '178', 'USER_TOKEN', '99');

    expect(res).toMatchObject({ valid: true, name: 'shop', pageAccessToken: 'PAGE_TOKEN' });
    expect(res.webhookError).toBeUndefined();
    const sub = calls.find(c => c.url.includes('/99/subscribed_apps'));
    expect(sub?.method).toBe('POST');
    expect(sub?.url).toContain('subscribed_fields=feed');
    expect(sub?.url).toContain('access_token=PAGE_TOKEN');
  });

  it('reports a failed Page subscription without failing the connection', async () => {
    mockFetch({
      '/99?': { id: '99', name: 'My Page', access_token: 'PAGE_TOKEN' },
      '/99/subscribed_apps': { error: { message: 'Missing pages_manage_metadata', code: 200 } },
    });
    const res = await new MetaGraphService().connectAccount('facebook', '99', 'USER_TOKEN', '99');
    expect(res.valid).toBe(true);
    expect(res.webhookError).toContain('pages_manage_metadata');
  });

  it('an invalid token is not connected and nothing is subscribed', async () => {
    const calls = mockFetch({ '/178?': { error: { message: 'Invalid OAuth access token' } } });
    const res = await new MetaGraphService().connectAccount('instagram', '178', 'BAD', '99');
    expect(res).toMatchObject({ valid: false, error: 'Invalid OAuth access token' });
    expect(calls.some(c => c.url.includes('subscribed_apps'))).toBe(false);
  });
});

describe('MetaGraphService rate limits and appsecret_proof', () => {
  const realFetch = global.fetch;
  const prevSecret = process.env.META_APP_SECRET;
  let calls: string[];

  /** Answers each call with the next queued response. */
  const queue = (...responses: { status: number; body: object; headers?: Record<string, string> }[]) => {
    calls = [];
    global.fetch = jest.fn((url: string) => {
      calls.push(url);
      const r = responses.shift() ?? { status: 500, body: { error: { message: 'no more responses' } } };
      return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status, headers: r.headers }));
    }) as typeof fetch;
  };

  beforeEach(() => jest.spyOn(Math, 'random').mockReturnValue(0)); // zero backoff in tests
  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
    if (prevSecret === undefined) delete process.env.META_APP_SECRET;
    else process.env.META_APP_SECRET = prevSecret;
  });

  it('backoffMs grows exponentially, is capped, and is jittered', () => {
    expect(backoffMs(1, 1)).toBe(2_000);
    expect(backoffMs(3, 1)).toBe(8_000);
    expect(backoffMs(10, 1)).toBe(30_000);
    expect(backoffMs(3, 0.5)).toBe(4_000);
  });

  it('readUsage takes the highest share from both headers', () => {
    const headers = new Headers({
      'x-app-usage': JSON.stringify({ call_count: 10, total_time: 20, total_cputime: 5 }),
      'x-business-use-case-usage': JSON.stringify({
        '178': [{ type: 'instagram', call_count: 80, total_time: 3, estimated_time_to_regain_access: 2 }],
      }),
    });
    expect(readUsage(headers)).toEqual({ pct: 80, regainMs: 120_000 });
    expect(readUsage(new Headers({ 'x-app-usage': 'not json' }))).toEqual({ pct: 0, regainMs: 0 });
  });

  it('retries a throttled call (code 4) and then succeeds', async () => {
    queue(
      { status: 400, body: { error: { message: 'Application request limit reached', code: 4 } } },
      { status: 200, body: { id: 'r1' } },
    );
    const res = await new MetaGraphService().replyToComment('instagram', 'c1', 'thanks', 'EAAtoken');
    expect(res).toEqual({ replyId: 'r1', success: true });
    expect(calls).toHaveLength(2);
  });

  it('never resends a POST after a 5xx, which may have gone through', async () => {
    queue({ status: 500, body: { error: { message: 'Internal error', code: 2 } } });
    const res = await new MetaGraphService().replyToComment('instagram', 'c1', 'thanks', 'EAAtoken');
    expect(res.success).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('stops retrying after 4 throttled attempts', async () => {
    const limited = { status: 429, body: { error: { message: 'Too many calls', code: 80002 } } };
    queue(limited, limited, limited, limited, limited);
    const res = await new MetaGraphService().replyToComment('instagram', 'c1', 'thanks', 'EAAtoken');
    expect(res.success).toBe(false);
    expect(calls).toHaveLength(4);
  });

  it('signs graph.facebook.com calls with appsecret_proof, not graph.instagram.com ones', async () => {
    process.env.META_APP_SECRET = 'app-secret';
    queue({ status: 200, body: { id: 'r1' } }, { status: 200, body: { id: 'r2' } });
    await new MetaGraphService().replyToComment('instagram', 'c1', 'hi', 'EAAtoken');
    await new MetaGraphService().replyToComment('instagram', 'c1', 'hi', 'IGAAtoken');
    const proof = createHmac('sha256', 'app-secret').update('EAAtoken').digest('hex');
    expect(calls[0]).toContain('graph.facebook.com/v26.0/');
    expect(calls[0]).toContain(`appsecret_proof=${proof}`);
    expect(calls[1]).toContain('graph.instagram.com/v26.0/');
    expect(calls[1]).not.toContain('appsecret_proof');
  });

  it('drops appsecret_proof once for a token from another Meta app', async () => {
    process.env.META_APP_SECRET = 'app-secret';
    queue(
      { status: 400, body: { error: { message: 'Invalid appsecret_proof provided in the API argument', code: 100 } } },
      { status: 200, body: { id: 'r1' } },
    );
    const res = await new MetaGraphService().replyToComment('instagram', 'c1', 'hi', 'EAAtoken');
    expect(res.success).toBe(true);
    expect(calls[1]).not.toContain('appsecret_proof');
  });
});

describe('MetaGraphService.publishToInstagram', () => {
  const realFetch = global.fetch;
  let calls: string[];
  const respond = (...bodies: object[]) => {
    calls = [];
    global.fetch = jest.fn((url: string) => {
      calls.push(url);
      return Promise.resolve(new Response(JSON.stringify(bodies.shift() ?? {}), { status: 200 }));
    }) as typeof fetch;
  };
  const limit = (used: number) => ({
    data: [{ quota_usage: used, config: { quota_total: 100, quota_duration: 86400 } }],
  });
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('sends alt text with a feed image, after checking the daily limit', async () => {
    respond(limit(3), { id: 'c1' }, { id: 'm1' }, { permalink: 'https://instagram.com/p/m1' });
    const res = await new MetaGraphService().publishToInstagram('178', 'IGtok', 'https://x/a.jpg', 'Hi', 'IMAGE', {
      altText: 'A chocolate cake',
    });
    expect(res).toMatchObject({ success: true, remotePostId: 'm1' });
    expect(calls[0]).toContain('/178/content_publishing_limit');
    const media = new URL(calls[1]).searchParams;
    expect(media.get('alt_text')).toBe('A chocolate cake');
    expect(media.get('caption')).toBe('Hi');
  });

  it('publishes a story with media_type STORIES, no caption and no alt text', async () => {
    respond(limit(3), { id: 'c1' }, { id: 'm1' }, {});
    await new MetaGraphService().publishToInstagram('178', 'IGtok', 'https://x/a.jpg', 'Hi', 'IMAGE', {
      story: true,
      altText: 'x',
    });
    const media = new URL(calls[1]).searchParams;
    expect(media.get('media_type')).toBe('STORIES');
    expect(media.get('image_url')).toBe('https://x/a.jpg');
    expect(media.has('caption')).toBe(false);
    expect(media.has('alt_text')).toBe(false);
  });

  it('stops before uploading when the daily publishing limit is used up', async () => {
    respond(limit(100));
    const res = await new MetaGraphService().publishToInstagram('178', 'IGtok', 'https://x/a.jpg', 'Hi');
    expect(res).toMatchObject({ success: false });
    expect(res.error).toContain('limit of 100 posts a day');
    expect(calls).toHaveLength(1);
  });

  it('no answer to the publish call: asks Instagram, and says unclear unless it is live', async () => {
    const publish = (state: string) => {
      global.fetch = jest.fn((url: string) => {
        if (url.includes('/media_publish')) return Promise.reject(new TypeError('fetch failed'));
        const body = url.includes('/178/media?')
          ? { id: 'c1' }
          : url.includes('/c1?')
            ? { status_code: state }
            : limit(3);
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      }) as typeof fetch;
      return new MetaGraphService().publishToInstagram('178', 'IGtok', 'https://x/a.jpg', 'Hi');
    };
    expect(await publish('FINISHED')).toMatchObject({ success: false, unclear: true });
    expect(await publish('PUBLISHED')).toMatchObject({ success: true });
  });

  it('no answer before anything was published is safe to try again', async () => {
    global.fetch = jest.fn((url: string) =>
      url.includes('/media?')
        ? Promise.reject(new TypeError('fetch failed'))
        : Promise.resolve(new Response(JSON.stringify(limit(3)), { status: 200 })),
    ) as typeof fetch;
    const res = await new MetaGraphService().publishToInstagram('178', 'IGtok', 'https://x/a.jpg', 'Hi');
    expect(res).toMatchObject({ success: false, retryable: true });
    expect(res.unclear).toBeUndefined();
  });
});

describe('MetaGraphService.hideComment', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it.each([
    ['instagram', 'hide'],
    ['facebook', 'is_hidden'],
  ] as const)('%s uses %s=true, never a delete', async (platform, param) => {
    const calls: { url: string; method?: string }[] = [];
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method });
      return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
    }) as typeof fetch;
    const res = await new MetaGraphService().hideComment(platform, '1789', 'EAAtoken');
    expect(res.success).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('POST');
    expect(new URL(calls[0].url).searchParams.get(param)).toBe('true');
  });
});

describe('MetaGraphService DM extras', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });
  const capture = () => {
    const calls: { url: string; method?: string; body: Record<string, unknown> }[] = [];
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      calls.push({
        url,
        method: init?.method,
        body: JSON.parse((init?.body as string | undefined) ?? '{}') as Record<string, unknown>,
      });
      return Promise.resolve(new Response(JSON.stringify({ result: 'success', message_id: 'mid1' }), { status: 200 }));
    }) as typeof fetch;
    return calls;
  };

  it('sets at most 4 Instagram ice breakers on messenger_profile with platform=instagram', async () => {
    const calls = capture();
    const res = await new MetaGraphService().setIceBreakers('instagram', ['a', 'b', 'c', 'd', 'e'], 'EAAtoken');
    expect(res.success).toBe(true);
    expect(calls[0].method).toBe('POST');
    expect(new URL(calls[0].url).pathname).toMatch(/\/me\/messenger_profile$/);
    expect(new URL(calls[0].url).searchParams.get('platform')).toBe('instagram');
    const [breakers] = calls[0].body.ice_breakers as { call_to_actions: unknown[] }[];
    expect(breakers.call_to_actions).toHaveLength(4);
  });

  it('sends quick replies cut to 20 characters', async () => {
    const calls = capture();
    await new MetaGraphService().sendMessage('1784', 'cust', 'Hi', 'EAAtoken', ['Talk to a person please now']);
    expect((calls[0].body.message as { quick_replies: { title: string }[] }).quick_replies[0].title).toBe(
      'Talk to a person ple',
    );
  });
});

describe('MetaGraphService growth reads', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('Business Discovery asks only for public counts and recent posts of that username', async () => {
    const urls: string[] = [];
    global.fetch = jest.fn((url: string) => {
      urls.push(url);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            business_discovery: {
              username: 'rival',
              followers_count: 900,
              media_count: 40,
              media: { data: [{ like_count: 12, comments_count: 3, timestamp: '2026-12-01T10:00:00+0000' }] },
            },
          }),
          { status: 200 },
        ),
      );
    }) as typeof fetch;
    const res = await new MetaGraphService().businessDiscovery('1784', 'rival', 'EAAtoken');
    expect(res).toMatchObject({ username: 'rival', followersCount: 900, mediaCount: 40, posts: [{ likes: 12 }] });
    const url = new URL(urls[0]);
    expect(url.pathname).toMatch(/\/1784$/);
    expect(url.searchParams.get('fields')).toMatch(/^business_discovery\.username\(rival\)\{.*followers_count/);
    await expect(new MetaGraphService().businessDiscovery('1784', 'rival){x', 'EAAtoken')).rejects.toThrow(
      'valid Instagram username',
    );
  });

  it('Business Discovery posts follow the after cursor page by page and stop at the max', async () => {
    const fields: string[] = [];
    global.fetch = jest.fn((url: string) => {
      const f = new URL(url).searchParams.get('fields') ?? '';
      fields.push(f);
      const page = f.includes('.after(C2)') ? 3 : f.includes('.after(C1)') ? 2 : 1;
      const media = {
        data: Array.from({ length: 50 }, (_, i) => ({ id: `${page}-${i}`, like_count: 1, media_type: 'IMAGE' })),
        paging: { cursors: { after: `C${page}` } },
      };
      return Promise.resolve(
        new Response(JSON.stringify({ business_discovery: { username: 'rival', followers_count: 9, media } }), {
          status: 200,
        }),
      );
    }) as typeof fetch;
    const res = await new MetaGraphService().businessDiscoveryPosts('1784', 'rival', 'EAAtoken', 120);
    expect(fields).toHaveLength(3);
    expect(fields[0]).toMatch(/media\.limit\(50\)\{id,caption/);
    expect(fields[1]).toContain('media.limit(50).after(C1)');
    expect(fields[2]).toContain('media.limit(20).after(C2)');
    expect(res.posts).toHaveLength(120);
    expect(res).toMatchObject({ username: 'rival', followersCount: 9, complete: false });
  });

  it('Business Discovery posts end when a page is short, and keep carousel children', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            business_discovery: {
              username: 'rival',
              media: {
                data: [
                  { id: '1', children: { data: [{ id: 'c1', media_type: 'IMAGE', media_url: 'https://x/1.jpg' }] } },
                ],
                paging: { cursors: { after: 'C1' } },
              },
            },
          }),
          { status: 200 },
        ),
      ),
    ) as typeof fetch;
    const res = await new MetaGraphService().businessDiscoveryPosts('1784', 'rival', 'EAAtoken');
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(res.complete).toBe(true);
    expect(res.posts[0].children).toEqual([{ id: 'c1', mediaType: 'IMAGE', mediaUrl: 'https://x/1.jpg' }]);
    await expect(new MetaGraphService().businessDiscoveryPosts('1784', 'rival', 'IGQWRtoken')).rejects.toThrow(
      'Facebook Login',
    );
  });

  it('Hashtag Search finds the id once, then reads top_media with user_id', async () => {
    const urls: string[] = [];
    global.fetch = jest.fn((url: string) => {
      urls.push(url);
      const body = url.includes('ig_hashtag_search') ? { data: [{ id: '178' }] } : { data: [{ like_count: 5 }] };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }) as typeof fetch;
    const res = await new MetaGraphService().hashtagTopMedia('1784', 'food', 'EAAtoken');
    expect(res).toMatchObject({ hashtagId: '178', posts: [{ likes: 5 }] });
    expect(new URL(urls[0]).searchParams.get('q')).toBe('food');
    expect(new URL(urls[1]).pathname).toMatch(/\/178\/top_media$/);
    expect(new URL(urls[1]).searchParams.get('user_id')).toBe('1784');

    urls.length = 0;
    await new MetaGraphService().hashtagTopMedia('1784', 'food', 'EAAtoken', '178');
    expect(urls).toHaveLength(1);
  });
});
