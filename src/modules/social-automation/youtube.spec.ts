import type { SocialAccount, SocialPost } from './entities/social-automation.entity';
import type { GoogleWorkspaceService } from '../integrations/google/google-workspace.service';
import type { IntegrationService } from '../integrations/integration.service';
import { SocialYoutubeService, toIncomingComments } from './services/social-youtube.service';

const thread = (over: Record<string, unknown> = {}, replies = 0) => ({
  snippet: {
    videoId: 'vid1',
    totalReplyCount: replies,
    topLevelComment: {
      id: 'c1',
      snippet: {
        textDisplay: 'Price?',
        authorDisplayName: 'Asha',
        authorChannelId: { value: 'UCasha' },
        publishedAt: '2026-11-21T10:00:00Z',
        ...over,
      },
    },
  },
});

describe('YouTube comments', () => {
  const since = new Date('2026-11-21T09:00:00Z');

  it('maps a new unanswered comment', () => {
    expect(toIncomingComments([thread()], 'UCbiz', since)).toEqual([
      {
        platform: 'youtube',
        targetAccountId: 'UCbiz',
        commentId: 'c1',
        commentText: 'Price?',
        postId: 'vid1',
        fromUserId: 'UCasha',
        fromUserName: 'Asha',
      },
    ]);
  });

  it('skips comments from before the channel was connected, answered threads and empty text', () => {
    const items = [
      thread({ publishedAt: '2026-11-20T10:00:00Z' }),
      thread({}, 2),
      thread({ textDisplay: '  ' }),
      { snippet: {} },
    ];
    expect(toIncomingComments(items, 'UCbiz', since)).toEqual([]);
  });
});

describe('YouTube polling', () => {
  const at = (id: string, publishedAt: string) => ({
    snippet: {
      videoId: 'v',
      totalReplyCount: 0,
      topLevelComment: { id, snippet: { textDisplay: id, publishedAt } },
    },
  });
  const account = {
    id: 'a1',
    businessId: 'b',
    pageId: 'int1',
    accountId: 'UCbiz',
    accountName: 'Biz',
    createdAt: new Date('2026-11-21T00:00:00Z'),
  } as unknown as SocialAccount;
  const now = Date.parse('2026-11-21T12:00:00Z');

  function service(pages: Array<{ items: unknown[]; nextPageToken: string }>) {
    const youtubeComments = jest.fn();
    pages.forEach(p => youtubeComments.mockResolvedValueOnce(p));
    const svc = new SocialYoutubeService(
      { youtubeComments } as unknown as GoogleWorkspaceService,
      { findOne: () => Promise.resolve({ type: 'google_youtube' }) } as unknown as IntegrationService,
    );
    return { svc, youtubeComments };
  }

  it('reads a second page while the first is still all newer than the last poll', async () => {
    const { svc, youtubeComments } = service([
      { items: [at('n1', '2026-11-21T11:59:00Z'), at('n2', '2026-11-21T11:30:00Z')], nextPageToken: 'p2' },
      { items: [at('n3', '2026-11-21T11:10:00Z'), at('old', '2026-11-21T09:00:00Z')], nextPageToken: 'p3' },
    ]);
    const found = await svc.newComments(account, now);
    expect(found.map(c => c.commentId)).toEqual(['n1', 'n2', 'n3']);
    expect(youtubeComments).toHaveBeenCalledTimes(2); // stopped at the page holding an old comment
    expect((youtubeComments.mock.calls[1] as unknown[])[2]).toBe('p2');
  });

  it('only looks back to the previous poll next time', async () => {
    const { svc } = service([
      { items: [at('n1', '2026-11-21T11:59:00Z')], nextPageToken: '' },
      { items: [at('n2', '2026-11-21T12:03:00Z'), at('n1', '2026-11-21T11:58:00Z')], nextPageToken: 'x' },
    ]);
    await svc.newComments(account, now);
    const second = await svc.newComments(account, now + 5 * 60_000);
    expect(second.map(c => c.commentId)).toEqual(['n2']);
  });
});

describe('YouTube upload', () => {
  const account = {
    businessId: 'b',
    pageId: 'int1',
    accountName: 'Biz',
    metadata: JSON.stringify({ youtube: { footer: 'WhatsApp us', defaults: { privacy: 'unlisted', tags: ['shop'] } } }),
  } as unknown as SocialAccount;
  const post = (over: object = {}) =>
    ({
      caption: 'Cake class\nPart one',
      mediaUrl: 'storage://youtube-parts/b/job/part-001.mp4',
      ...over,
    }) as SocialPost;

  function service() {
    const google = {
      youtubeUpload: jest.fn().mockResolvedValue('vid1'),
      youtubeApi: jest.fn().mockResolvedValue({}),
      youtubeReply: jest.fn().mockResolvedValue(undefined),
    };
    const storage = {
      getFile: jest.fn().mockResolvedValue(Buffer.from('mp4')),
      deleteFile: jest.fn().mockResolvedValue(undefined),
    };
    const svc = new SocialYoutubeService(
      google as unknown as GoogleWorkspaceService,
      { findOne: () => Promise.resolve({ type: 'google_youtube' }) } as unknown as IntegrationService,
      storage as never,
    );
    return { svc, google, storage };
  }

  afterEach(() => {
    delete process.env.YOUTUBE_DAILY_QUOTA;
  });

  it("sends the part with the channel's defaults and footer, and then deletes the part", async () => {
    const { svc, google, storage } = service();
    expect(await svc.upload(account, post({ options: '{"privacy":"public"}' }))).toEqual({
      videoId: 'vid1',
      warnings: [],
    });
    expect(google.youtubeUpload).toHaveBeenCalledWith(expect.anything(), {
      title: 'Cake class',
      description: 'Part one\n\nWhatsApp us',
      data: Buffer.from('mp4'),
      mimetype: 'video/mp4',
      tags: ['shop'],
      categoryId: '22',
      privacyStatus: 'public',
      madeForKids: false,
    });
    expect(storage.deleteFile).toHaveBeenCalledWith('youtube-parts/b/job/part-001.mp4');
  });

  it('a playlist that fails is a warning: the video is out, so the post must not look failed', async () => {
    const { svc, google } = service();
    google.youtubeApi.mockRejectedValue(new Error('playlist not found'));
    expect(await svc.upload(account, post({ options: '{"playlistId":"PL1"}' }))).toEqual({
      videoId: 'vid1',
      warnings: ['Not added to the playlist: playlist not found'],
    });
  });

  it.each(['storage://youtube-parts/other/job/part-001.mp4', 'storage://youtube-parts/b/../other/part-001.mp4'])(
    "does not read another business's file: %s",
    async mediaUrl => {
      const { svc, google, storage } = service();
      await expect(svc.upload(account, post({ mediaUrl }))).rejects.toThrow('not available');
      expect(storage.getFile).not.toHaveBeenCalled();
      expect(google.youtubeUpload).not.toHaveBeenCalled();
    },
  );

  it("refuses a call that does not fit in today's quota, before calling Google", async () => {
    process.env.YOUTUBE_DAILY_QUOTA = '1640';
    const { svc, google } = service();
    await svc.upload(account, post());
    expect(svc.quota('int1')).toMatchObject({ used: 1600, left: 40 });
    await expect(svc.reply(account, 'c1', 'Thanks')).rejects.toThrow('daily quota');
    expect(google.youtubeReply).not.toHaveBeenCalled();
  });
});
