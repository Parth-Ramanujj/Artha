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
    update: jest.fn((_id: string, patch: { metadata: string }) => {
      account.metadata = patch.metadata;
      return Promise.resolve();
    }),
  };
  const call = jest.fn();
  const sendText = jest.fn(() => Promise.resolve({}));
  const svc = new YoutubeStudioService(
    accountRepo as unknown as Repository<SocialAccount>,
    {} as Repository<SocialPost>,
    {} as Repository<SocialCommentLog>,
    { call, quota: () => ({ left: 10_000 }) } as unknown as SocialYoutubeService,
    {} as StorageService,
    { mayUseSession: (_b: string, id: string) => Promise.resolve(id !== 'foreign') } as unknown as BusinessService,
    { sendText } as unknown as MessageService,
  );
  return { svc, account, call, sendText };
}

const alerts = { sessionId: 's1', announceNewVideos: true, announceChats: ['120363@g.us'] };

describe('YoutubeStudioService', () => {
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
});
