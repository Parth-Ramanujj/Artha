import type { Repository } from 'typeorm';
import type { StorageService } from '../../common/storage/storage.service';
import type { BusinessService } from '../business/business.service';
import type { MessageService } from '../message/message.service';
import type { SocialAccount, SocialCommentLog, SocialPost } from './entities/social-automation.entity';
import type { SocialYoutubeService } from './services/social-youtube.service';
import { YoutubeStudioService } from './youtube-studio.service';

const playlistPage = (videos: Array<[string, string]>) => ({
  items: videos.map(([id, privacy]) => ({
    snippet: { title: `Video ${id}`, resourceId: { videoId: id } },
    status: { privacyStatus: privacy },
  })),
});

function setup(settings: Record<string, unknown>) {
  const account = {
    id: 'acc',
    businessId: 'biz',
    platform: 'youtube',
    accountId: 'UC' + 'a'.repeat(22),
    pageId: 'int1',
    metadata: JSON.stringify({ youtube: settings }),
  } as unknown as SocialAccount;
  const accountRepo = {
    findOne: jest.fn(() => Promise.resolve(account)),
    find: jest.fn(({ where }: { where: { id?: string } }) =>
      Promise.resolve([account, { ...account, id: 'acc2' }].filter(a => !where.id || a.id === where.id)),
    ),
    update: jest.fn((_id: string, patch: { metadata: string }) => {
      account.metadata = patch.metadata;
      return Promise.resolve();
    }),
  };
  const call = jest.fn();
  const reply = jest.fn(() => Promise.resolve());
  const log = { id: 'l', commentId: 'c1', accountId: 'acc2' as string | null, replied: false };
  const logRepo = {
    findOne: jest.fn(() => Promise.resolve({ ...log })),
    update: jest.fn((where: string | { replied?: boolean }, patch: object) => {
      if (typeof where !== 'string' && where.replied !== log.replied) return Promise.resolve({ affected: 0 });
      Object.assign(log, patch);
      return Promise.resolve({ affected: 1 });
    }),
  };
  const sendText = jest.fn(() => Promise.resolve({}));
  const svc = new YoutubeStudioService(
    accountRepo as unknown as Repository<SocialAccount>,
    {} as Repository<SocialPost>,
    logRepo as unknown as Repository<SocialCommentLog>,
    { call, reply, quota: () => ({ left: 10_000 }) } as unknown as SocialYoutubeService,
    {} as StorageService,
    { mayUseSession: (_b: string, id: string) => Promise.resolve(id !== 'foreign') } as unknown as BusinessService,
    { sendText } as unknown as MessageService,
  );
  return { svc, account, accountRepo, call, sendText, reply, log };
}

const alerts = { sessionId: 's1', announceNewVideos: true, announceChats: ['120363@g.us'] };

describe('YoutubeStudioService', () => {
  it('answers a comment once, from the channel it was written on', async () => {
    const { svc, reply, log } = setup({});
    await svc.replyToComment('biz', 'l', 'Thanks!');
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ id: 'acc2' }), 'c1', 'Thanks!');
    await expect(svc.replyToComment('biz', 'l', 'Thanks!')).rejects.toThrow('already answered');
    expect(reply).toHaveBeenCalledTimes(1);
    Object.assign(log, { replied: false, accountId: null }); // logged before channels were recorded
    await expect(svc.replyToComment('biz', 'l', 'Thanks!')).rejects.toThrow('which channel');
  });

  it('a paused channel neither answers nor hides', async () => {
    const { svc, account, accountRepo, reply, call } = setup({ moderation: { enabled: true, blockedWords: ['spam'] } });
    account.paused = true;
    accountRepo.find.mockResolvedValue([account]);
    await expect(svc.replyToComment('biz', 'l', 'Thanks!')).rejects.toThrow('paused');
    await expect(svc.bulkReplace('biz', 'acc', 'a', 'b', false)).rejects.toThrow('paused');
    expect(await svc.moderate(account, { commentText: 'spam', commentId: 'c' } as never)).toBeNull();
    expect(reply).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it("does not announce through another business's WhatsApp number", async () => {
    const { svc, account, call, sendText } = setup({ alerts: { ...alerts, sessionId: 'foreign' } });
    call.mockResolvedValueOnce(playlistPage([['old', 'public']]));
    await svc.pollExtras(account, 1_000_000_000);
    call.mockResolvedValueOnce(playlistPage([['new', 'public']]));
    await svc.pollExtras(account, 1_000_000_000 + 16 * 60_000);
    expect(sendText).not.toHaveBeenCalled();
  });

  it('announces only videos that went public after announcing was switched on', async () => {
    const { svc, account, call, sendText } = setup({ alerts });
    call.mockResolvedValueOnce(playlistPage([['old', 'public']]));
    await svc.pollExtras(account, 1_000_000_000);
    expect(sendText).not.toHaveBeenCalled(); // first look only remembers what is there

    call.mockResolvedValueOnce(
      playlistPage([
        ['sched', 'private'],
        ['new', 'public'],
        ['old', 'public'],
      ]),
    );
    await svc.pollExtras(account, 1_000_000_000 + 16 * 60_000);
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText).toHaveBeenCalledWith('s1', {
      chatId: '120363@g.us',
      text: expect.stringContaining('https://youtu.be/new') as string,
    });

    call.mockResolvedValueOnce(
      playlistPage([
        ['sched', 'public'],
        ['new', 'public'],
      ]),
    );
    await svc.pollExtras(account, 1_000_000_000 + 32 * 60_000);
    expect(sendText).toHaveBeenCalledTimes(2); // the scheduled video is announced once it goes public
  });

  it('says the report was sent only when WhatsApp took it', async () => {
    const owner = { sessionId: 's1', ownerPhone: '919876543210', weeklyReport: true };
    const ok = setup({ alerts: owner });
    ok.call.mockResolvedValue({});
    await expect(ok.svc.sendReport('biz', 'acc')).resolves.toHaveProperty('text');
    expect(ok.sendText).toHaveBeenCalledWith('s1', expect.objectContaining({ chatId: '919876543210@c.us' }));

    for (const bad of [{ ownerPhone: '' }, { sessionId: '' }, { sessionId: 'foreign' }, { ownerPhone: '123' }]) {
      const { svc, call, sendText, accountRepo } = setup({ alerts: { ...owner, ...bad } });
      call.mockResolvedValue({});
      await expect(svc.sendReport('biz', 'acc')).rejects.toThrow('YouTube settings');
      expect(sendText).not.toHaveBeenCalled();
      expect(accountRepo.update).not.toHaveBeenCalled();
    }

    const offline = setup({ alerts: owner });
    offline.call.mockResolvedValue({});
    offline.sendText.mockRejectedValue(new Error('Session is not active'));
    await expect(offline.svc.sendReport('biz', 'acc')).rejects.toThrow('The report was not sent');
    expect(offline.accountRepo.update).not.toHaveBeenCalled(); // the next report still compares with the last sent one

    // The weekly run only logs a failed send and does not try again the same day.
    const monday = new Date(2026, 10, 2, 10).getTime();
    await offline.svc.pollExtras(offline.account, monday);
    expect(offline.sendText).toHaveBeenCalledTimes(2);
    expect(offline.accountRepo.update).toHaveBeenCalledTimes(1);
  });

  it('hides spam comments only when moderation is on', async () => {
    const off = setup({});
    const comment = { platform: 'youtube', commentId: 'c1', commentText: 'visit www.scam.xyz' } as never;
    expect(await off.svc.moderate(off.account, comment)).toBeNull();

    const on = setup({ moderation: { enabled: true, action: 'rejected', banAuthor: true } });
    on.call.mockResolvedValueOnce({});
    expect(await on.svc.moderate(on.account, comment)).toBe('contains a link');
    expect(on.call).toHaveBeenCalledWith(on.account, 'POST', 'comments/setModerationStatus', {
      id: 'c1',
      moderationStatus: 'rejected',
      banAuthor: 'true',
    });
  });

  it('bulk replace dry run lists matching videos without editing', async () => {
    const { svc, call } = setup({});
    call
      .mockResolvedValueOnce({ items: [{ contentDetails: { videoId: 'v1' } }, { contentDetails: { videoId: 'v2' } }] })
      .mockResolvedValueOnce({
        items: [
          { id: 'v1', snippet: { title: 'One', description: 'Call 111 now' } },
          { id: 'v2', snippet: { title: 'Two', description: 'Nothing here' } },
        ],
      });
    const res = await svc.bulkReplace('biz', 'acc', '111', '222', true);
    expect(res).toEqual({ scanned: 2, matches: [{ id: 'v1', title: 'One' }], quotaNeeded: 50 });
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('bulk replace changes only the matching description and stops when the quota runs out', async () => {
    const { svc, call } = setup({});
    const ids = ['v1', 'v2', 'v3', 'v4'];
    const snippet = { title: 'T', categoryId: '22', tags: ['cake'], description: 'Call 111 or 111' };
    call
      .mockResolvedValueOnce({ items: ids.map(videoId => ({ contentDetails: { videoId } })) })
      .mockResolvedValueOnce({
        items: ids.map(id => ({ id, snippet: id === 'v1' ? { title: 'Other', description: 'x' } : snippet })),
      })
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('YouTube daily quota nearly used'));
    expect(await svc.bulkReplace('biz', 'acc', '111', '222', false)).toEqual({
      scanned: 4,
      updated: 1,
      failed: [{ id: 'v3', title: 'T', error: 'YouTube daily quota nearly used' }],
    });
    expect(call).toHaveBeenCalledTimes(4); // v4 is not tried
    expect(call).toHaveBeenNthCalledWith(
      3,
      expect.anything(),
      'PUT',
      'videos',
      { part: 'snippet' },
      { id: 'v2', snippet: { ...snippet, description: 'Call 222 or 222' } },
    );
  });

  it("tells the owner about a competitor's next video, not about the ones already there", async () => {
    const { svc, account, call, sendText } = setup({
      alerts: { sessionId: 's1', ownerPhone: '919876543210', competitorAlerts: true },
      competitors: [{ channelId: 'UC' + 'c'.repeat(22), title: 'Rival' }],
    });
    const HOUR = 3_600_000;
    call.mockResolvedValueOnce(playlistPage([['old', 'public']]));
    await svc.pollExtras(account, 1_000_000_000);
    await svc.pollExtras(account, 1_000_000_000 + HOUR / 2); // looked at once an hour
    expect(call).toHaveBeenCalledTimes(1);
    expect(sendText).not.toHaveBeenCalled();
    call.mockResolvedValueOnce(
      playlistPage([
        ['new', 'public'],
        ['old', 'public'],
      ]),
    );
    await svc.pollExtras(account, 1_000_000_000 + HOUR);
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText).toHaveBeenCalledWith('s1', {
      chatId: '919876543210@c.us',
      text: expect.stringContaining('youtu.be/new') as string,
    });
  });
});
