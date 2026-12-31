import { BadRequestException } from '@nestjs/common';
import type { GoogleWorkspaceService } from '../integrations/google/google-workspace.service';
import type { IntegrationService } from '../integrations/integration.service';
import { ScraperYoutubeService, youtubeTarget } from './scraper-youtube.service';

const ID = 'UCBR8-60-B28hp2BmDPdntcQ';
const VIDEO = 'dQw4w9WgXcQ';

describe('youtubeTarget', () => {
  it.each([
    ['@YouTube', { channel: { forHandle: 'YouTube' } }],
    [' YouTube ', { channel: { forHandle: 'YouTube' } }],
    [ID, { channel: { id: ID } }],
    [`https://www.youtube.com/channel/${ID}/videos`, { channel: { id: ID } }],
    ['youtube.com/@YouTube/featured?x=1', { channel: { forHandle: 'YouTube' } }],
    ['https://www.youtube.com/@%E0%AA%97%E0%AB%81', { channel: { forHandle: 'ગુ' } }],
    ['https://www.youtube.com/user/Google', { channel: { forUsername: 'Google' } }],
    ['https://www.youtube.com/c/Google', { channel: { forHandle: 'Google' } }],
    [`https://www.youtube.com/watch?t=5&v=${VIDEO}#x`, { video: VIDEO }],
    [`https://m.youtube.com/watch?v=${VIDEO}`, { video: VIDEO }],
    [`https://youtu.be/${VIDEO}?si=abc`, { video: VIDEO }],
    [`https://www.youtube.com/shorts/${VIDEO}`, { video: VIDEO }],
  ])('reads %s', (text, target) => expect(youtubeTarget(text)).toEqual(target));

  it.each(['padosi agent', '@', 'https://www.youtube.com/', 'https://example.com/@x', 'https://youtube.com/@%E0%A'])(
    'refuses %s',
    text => expect(() => youtubeTarget(text)).toThrow(BadRequestException),
  );
});

describe('ScraperYoutubeService', () => {
  const youtubeApi = jest.fn();
  const findOne = jest.fn();
  const service = new ScraperYoutubeService(
    { youtubeApi } as unknown as GoogleWorkspaceService,
    { findOne } as unknown as IntegrationService,
  );
  const before = process.env.YOUTUBE_API_KEY;
  /** One answer after the other. */
  const answers = (...list: Array<[number, unknown]>) => {
    const spy = jest.spyOn(global, 'fetch');
    for (const [status, body] of list) spy.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
    return spy;
  };
  const asked = (spy: jest.SpyInstance, n: number) => {
    const url = new URL(String((spy.mock.calls[n] as unknown[])[0]));
    return { path: url.pathname.split('/').pop(), ...Object.fromEntries(url.searchParams) };
  };
  const channel = {
    id: ID,
    snippet: { title: 'YouTube', customUrl: '@youtube', thumbnails: { medium: { url: 'https://yt3/x' } } },
    statistics: { subscriberCount: '46900000', videoCount: '0', hiddenSubscriberCount: false },
    contentDetails: { relatedPlaylists: { uploads: 'UUx' } },
  };

  beforeEach(() => (process.env.YOUTUBE_API_KEY = 'test-key'));
  afterEach(() => {
    jest.restoreAllMocks();
    youtubeApi.mockReset();
    findOne.mockReset();
    if (before === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = before;
  });

  it('reads a channel, with the key in a header and not in the address', async () => {
    const spy = answers([200, { items: [channel] }]);
    await expect(service.get('channel', '@YouTube')).resolves.toMatchObject({
      channel: {
        id: ID,
        handle: '@youtube',
        subscribers: 46_900_000,
        videos: 0,
        views: null,
        picture: 'https://yt3/x',
      },
    });
    expect(asked(spy, 0)).toMatchObject({ path: 'channels', forHandle: 'YouTube' });
    const [url, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain('test-key');
    expect(init.headers).toEqual({ 'X-Goog-Api-Key': 'test-key' });
  });

  it('shows no subscriber count when the channel hides it, and no 1970 as its start', async () => {
    const hidden = {
      ...channel,
      snippet: { publishedAt: '1970-01-01T00:00:00Z' },
      statistics: { subscriberCount: '0', hiddenSubscriberCount: true },
    };
    answers([200, { items: [hidden] }]);
    await expect(service.get('channel', ID)).resolves.toMatchObject({
      channel: { subscribers: null, created_at: null },
    });
  });

  it('lists the videos of the channel a video belongs to, a page at a time', async () => {
    const spy = answers(
      [200, { items: [{ snippet: { channelId: ID } }] }],
      [200, { items: [channel] }],
      [200, { items: [{ contentDetails: { videoId: VIDEO } }], nextPageToken: 'NEXT' }],
      [200, { items: [{ id: VIDEO, snippet: { title: 'A' }, statistics: { viewCount: '9' } }] }],
    );
    await expect(service.get('videos', `https://youtu.be/${VIDEO}`, 'PAGE')).resolves.toMatchObject({
      videos: [{ id: VIDEO, title: 'A', views: 9, likes: null }],
      next_cursor: 'NEXT',
    });
    expect(asked(spy, 1)).toMatchObject({ path: 'channels', id: ID });
    expect(asked(spy, 2)).toMatchObject({ path: 'playlistItems', playlistId: 'UUx', pageToken: 'PAGE' });
    expect(asked(spy, 3)).toMatchObject({ path: 'videos', id: VIDEO });
  });

  it('shows a channel that never uploaded as empty', async () => {
    answers([200, { items: [channel] }], [404, { error: { errors: [{ reason: 'playlistNotFound' }] } }]);
    await expect(service.get('videos', ID)).resolves.toMatchObject({ videos: [], next_cursor: null });
  });

  it('gives the comments of a whole channel, replies after their comment', async () => {
    const said = (id: string, by?: string) => ({
      id,
      snippet: {
        textDisplay: `text ${id}`,
        likeCount: 2,
        authorDisplayName: '@a',
        ...(by && { authorChannelId: { value: by } }),
      },
    });
    const spy = answers([
      200,
      {
        items: [
          {
            snippet: { channelId: ID, videoId: VIDEO, topLevelComment: said('c1', 'UCa') },
            replies: { comments: [said('c1.r', ID)] },
          },
          {
            snippet: {
              channelId: ID,
              videoId: VIDEO,
              topLevelComment: { id: 'c2', snippet: { textDisplay: '', imageUrl: 'https://x' } },
            },
          },
        ],
        nextPageToken: 'NEXT',
      },
    ]);
    const read = (await service.get('comments', ID)) as { comments: Array<Record<string, unknown>> };
    expect(read).toMatchObject({ owner: ID, next_cursor: 'NEXT' });
    expect(read.comments.map(c => [c.id, c.reply, (c.author as { id: string } | null)?.id])).toEqual([
      ['c1', false, 'UCa'],
      ['c1.r', true, ID],
      ['c2', false, undefined],
    ]);
    expect(read.comments.map(c => [c.text, c.picture])).toEqual([
      ['text c1', false],
      ['text c1.r', false],
      [null, true],
    ]);
    expect(read.comments[0].link).toBe(`https://www.youtube.com/watch?v=${VIDEO}&lc=c1`);
    expect(asked(spy, 0)).toMatchObject({
      allThreadsRelatedToChannelId: ID,
      textFormat: 'plainText',
      maxResults: '100',
    });
  });

  it('shows a video with comments turned off as having none', async () => {
    const spy = answers([403, { error: { errors: [{ reason: 'commentsDisabled' }] } }]);
    await expect(service.get('comments', `https://youtu.be/${VIDEO}`)).resolves.toMatchObject({ comments: [] });
    expect(asked(spy, 0)).toMatchObject({ videoId: VIDEO });
  });

  it('keeps the order of the search, with the counts of each channel', async () => {
    answers(
      [200, { items: [{ snippet: { channelId: 'UCb' } }, { snippet: { channelId: 'UCa' } }] }],
      [200, { items: [{ id: 'UCa' }, { id: 'UCb', statistics: { subscriberCount: '5' } }] }],
    );
    await expect(service.get('channels', 'padosi agent')).resolves.toMatchObject({
      channels: [{ id: 'UCb', subscribers: 5 }, { id: 'UCa' }],
    });
  });

  it.each([
    [400, { errors: [{ reason: 'badRequest' }], details: [{ reason: 'API_KEY_INVALID' }] }, 503, /not valid/],
    [403, { errors: [{ reason: 'accessNotConfigured' }] }, 503, /YouTube Data API v3/],
    [403, { errors: [{ reason: 'forbidden' }], details: [{ reason: 'API_KEY_SERVICE_BLOCKED' }] }, 503, /restrictions/],
    [403, { errors: [{ reason: 'channelSuspended' }], message: 'Channel suspended' }, 502, /Channel suspended/],
    [403, { errors: [{ reason: 'quotaExceeded' }] }, 429, /used up/],
    [429, { details: [{ reason: 'RATE_LIMIT_EXCEEDED', metadata: { quota_unit: '1/d/{project}' } }] }, 429, /used up/],
    [403, { errors: [{ reason: 'rateLimitExceeded' }] }, 429, /Wait a minute/],
    [400, { errors: [{ reason: 'invalidPageToken' }] }, 400, /expired/],
    [404, { errors: [{ reason: 'videoNotFound' }] }, 404, /private or deleted/],
    [500, { message: 'The <code><a href="/x">part</a></code> is wrong' }, 502, /The part is wrong/],
  ])('says what to do about Google error %s %j', async (status, error, code, message) => {
    answers([status, { error }]);
    await expect(service.get('channel', ID)).rejects.toMatchObject({
      status: code,
      message: expect.stringMatching(message) as string,
    });
  });

  it('says so when there is no such channel, no key, no answer, no text or no such question', async () => {
    const spy = answers([200, {}]);
    await expect(service.get('channel', '@nobody')).rejects.toMatchObject({ status: 404 });
    spy.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(service.get('channel', ID)).rejects.toMatchObject({ status: 503 });
    const calls = spy.mock.calls.length;
    await expect(service.get('channel', '  ')).rejects.toMatchObject({ status: 400 });
    await expect(service.get('constructor', 'x')).rejects.toMatchObject({ status: 400 });
    delete process.env.YOUTUBE_API_KEY;
    await expect(service.get('channel', ID)).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining('YOUTUBE_API_KEY') as string,
    });
    expect(spy.mock.calls).toHaveLength(calls);
  });

  it("subscribes only from the business's own YouTube connection, and takes twice as done", async () => {
    findOne.mockResolvedValue({ type: 'google_youtube' });
    youtubeApi.mockResolvedValueOnce({ id: 's' });
    await expect(service.subscribe('b1', 'i1', ID)).resolves.toEqual({ already: false });
    expect(findOne).toHaveBeenCalledWith('i1', 'b1');
    expect((youtubeApi.mock.calls[0] as unknown[]).slice(1)).toEqual([
      'POST',
      'subscriptions',
      { part: 'snippet' },
      { snippet: { resourceId: { kind: 'youtube#channel', channelId: ID } } },
    ]);

    youtubeApi.mockRejectedValueOnce(
      new BadRequestException('The subscription that you are trying to create already exists.'),
    );
    await expect(service.subscribe('b1', 'i1', ID)).resolves.toEqual({ already: true });
    youtubeApi.mockRejectedValueOnce(new BadRequestException('Subscribing to your own channel is not supported.'));
    await expect(service.subscribe('b1', 'i1', ID)).rejects.toMatchObject({ status: 400 });

    findOne.mockResolvedValue({ type: 'google_gmail' });
    await expect(service.subscribe('b1', 'i1', ID)).rejects.toMatchObject({ status: 400 });
    expect(youtubeApi).toHaveBeenCalledTimes(3);
  });
});
