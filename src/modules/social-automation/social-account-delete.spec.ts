import { DataSource } from 'typeorm';
import * as entities from './entities/social-automation.entity';
import { SocialAutomationService } from './social-automation.service';
import { SocialEventQueueService } from './social-event-queue.service';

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
});
