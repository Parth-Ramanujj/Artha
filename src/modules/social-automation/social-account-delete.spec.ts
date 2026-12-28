import { DataSource } from 'typeorm';
import * as entities from './entities/social-automation.entity';
import { SocialAutomationService } from './social-automation.service';
import { SocialEventQueueService } from './social-event-queue.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const { SocialAccount, SocialMessage, SocialCommentLog, SocialPost } = entities;

describe('social data does not outlive its purpose (COMP-02)', () => {
  let ds: DataSource;
  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: Object.values(entities).filter(e => typeof e === 'function') as never,
      synchronize: true,
    });
    await ds.initialize();
  });
  afterEach(() => ds.destroy());

  const account = (accountId: string) =>
    ds.getRepository(SocialAccount).save({
      businessId: 'b',
      platform: 'instagram',
      accountName: 'Cakes',
      accountId,
      accessToken: 'T',
      metadata: '{}',
    });
  const chat = (accountId: string, createdAt = new Date()) =>
    ds.getRepository(SocialMessage).save({
      businessId: 'b',
      accountId,
      platform: 'instagram',
      threadId: 't',
      direction: 'in',
      text: 'hi',
      createdAt,
    });

  it('removing an account removes its chats and comments, not those of another account, nor its posts', async () => {
    const [gone, stays] = [await account('1'), await account('2')];
    for (const a of [gone, stays]) {
      await chat(a.id);
      await ds.getRepository(SocialCommentLog).save({
        businessId: 'b',
        accountId: a.id,
        platform: 'instagram',
        postId: 'p',
        commentId: a.id,
        commentText: 'nice',
      });
    }
    await ds
      .getRepository(SocialPost)
      .save({ businessId: 'b', accountId: gone.id, platform: 'instagram', caption: 'c', mediaUrl: '' });
    const none = {} as never;
    const service = new SocialAutomationService(ds.getRepository(SocialAccount), none, none, none, none, none, none);
    await expect(service.deleteAccount('other', gone.id)).rejects.toThrow('not found');
    await service.deleteAccount('b', gone.id);
    expect((await ds.getRepository(SocialAccount).find()).map(a => a.id)).toEqual([stays.id]);
    expect((await ds.getRepository(SocialMessage).find()).map(m => m.accountId)).toEqual([stays.id]);
    expect((await ds.getRepository(SocialCommentLog).find()).map(m => m.accountId)).toEqual([stays.id]);
    expect(await ds.getRepository(SocialPost).count()).toBe(1);
  });

  it("removing an entry another business took over leaves that business's Telegram bot connected", async () => {
    const fetched = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{"ok":true,"result":true}'));
    const none = {} as never;
    const service = new SocialAutomationService(ds.getRepository(SocialAccount), none, none, none, none, none, none);
    const bot = async (accountId: string) => {
      const { id } = await account(accountId);
      await ds.getRepository(SocialAccount).update(id, { platform: 'telegram' });
      await service.deleteAccount('b', id);
    };
    try {
      await bot('replaced-1');
      expect(fetched).not.toHaveBeenCalled();
      await bot('42');
      expect(fetched).toHaveBeenCalledTimes(1);
    } finally {
      fetched.mockRestore();
    }
  });

  it('old chats are removed only when a number of days is set', async () => {
    await chat('a', new Date(Date.now() - 100 * 86_400_000));
    await chat('a');
    const tick = () =>
      new SocialEventQueueService(
        ds.getRepository(entities.SocialEvent),
        ds.getRepository(SocialCommentLog),
        {} as never,
        {} as never,
      ).tick();
    const count = () => ds.getRepository(SocialMessage).count();
    await tick();
    expect(await count()).toBe(2);
    process.env.SOCIAL_RETENTION_DAYS = '90';
    try {
      await tick();
      expect(await count()).toBe(1);
    } finally {
      delete process.env.SOCIAL_RETENTION_DAYS;
    }
  });

  it('YouTube comments are removed after 30 days without any setting, those of other platforms stay', async () => {
    const now = Date.now();
    const comment = (platform: 'youtube' | 'instagram', days: number) =>
      ds.getRepository(SocialCommentLog).save({
        businessId: 'b',
        platform,
        postId: 'p',
        commentId: `${platform}-${days}`,
        commentText: 'nice',
        createdAt: new Date(now - days * 86_400_000),
      });
    for (const days of [31, 29, 1]) {
      await comment('youtube', days);
      await comment('instagram', days);
    }
    const service = new SocialEventQueueService(
      ds.getRepository(entities.SocialEvent),
      ds.getRepository(SocialCommentLog),
      {} as never,
      {} as never,
    );
    const left = async () => (await ds.getRepository(SocialCommentLog).find()).map(c => c.commentId).sort();
    const instagram = ['instagram-1', 'instagram-29', 'instagram-31'];
    await service.tick(new Date(now));
    expect(await left()).toEqual([...instagram, 'youtube-1', 'youtube-29']);
    await service.tick(new Date(now + 2 * 86_400_000));
    expect(await left()).toEqual([...instagram, 'youtube-1']);
  });
});
