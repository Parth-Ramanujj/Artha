import { DataSource } from 'typeorm';
import {
  SocialAccount,
  SocialCommentLog,
  SocialCommentRule,
  SocialMessage,
  SocialPost,
} from './entities/social-automation.entity';
import { SocialApprovalService } from './social-approval.service';
import { SocialAutomationService } from './social-automation.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const NOW = new Date();
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

/** Real scheduler, approval and tables; only Meta is a fake. */
describe('scheduled posts and approval', () => {
  let ds: DataSource;
  let service: SocialAutomationService;
  let approval: SocialApprovalService;
  let account: SocialAccount;
  let published: string[];
  let whilePublishing: () => Promise<unknown>;
  let suspended: string[];

  const server = () =>
    new SocialAutomationService(
      ds.getRepository(SocialAccount),
      ds.getRepository(SocialPost),
      ds.getRepository(SocialCommentRule),
      ds.getRepository(SocialCommentLog),
      ds.getRepository(SocialMessage),
      {
        publishToInstagram: async (_id: string, token: string, _url: string, caption: string) => {
          published.push(`${token}: ${caption}`);
          await whilePublishing();
          return { success: true, remotePostId: 'ig1' };
        },
      } as never,
      { check: () => Promise.resolve({ mode: 'live' }) } as never,
      ...(Array<undefined>(8).fill(undefined) as []),
      { suspendedIds: () => Promise.resolve(suspended) } as never,
    );

  beforeEach(async () => {
    process.env.BASE_URL = 'https://api.example';
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SocialAccount, SocialCommentLog, SocialCommentRule, SocialMessage, SocialPost],
      synchronize: true,
    });
    await ds.initialize();
    account = await ds.getRepository(SocialAccount).save({
      businessId: 'biz',
      platform: 'instagram',
      accountName: 'Cakes',
      accountId: '178',
      accessToken: 'tok',
      metadata: '{}',
    });
    published = [];
    suspended = [];
    whilePublishing = () => Promise.resolve();
    service = server();
    approval = new SocialApprovalService(ds.getRepository(SocialPost), ds.getRepository(SocialAccount), {
      log: jest.fn(),
    } as never);
  });

  afterEach(async () => {
    delete process.env.BASE_URL;
    await ds.destroy();
  });

  const post = (caption: string, over: Partial<SocialPost> = {}) =>
    ds.getRepository(SocialPost).save({
      businessId: 'biz',
      accountId: account.id,
      platform: 'instagram',
      caption,
      mediaUrl: 'https://cdn.example/c.jpg',
      status: 'scheduled',
      scheduledAt: minutes(-1),
      approval: 'approved',
      ...over,
    });
  const stored = (id: string) => ds.getRepository(SocialPost).findOneByOrFail({ id });

  it('publishes only approved posts whose time has come', async () => {
    const due = await post('approved');
    await post('no approval needed', { approval: 'not_needed' });
    const waiting = await post('pending', { approval: 'pending' });
    await post('sent back', { approval: 'rejected' });
    await post('tomorrow', { scheduledAt: minutes(24 * 60) });
    await post('a draft', { status: 'draft' });
    await service.tick(NOW);
    expect(published.sort()).toEqual(['tok: approved', 'tok: no approval needed']);
    expect(await stored(due.id)).toMatchObject({ status: 'published', remotePostId: 'ig1' });
    expect(await stored(waiting.id)).toMatchObject({ status: 'scheduled' });
    await service.tick(NOW);
    expect(published).toHaveLength(2);
  });

  it('checks approval and time again for each post, after the earlier ones went out', async () => {
    await post('first', { scheduledAt: minutes(-5) });
    const moved = await post('moved', { scheduledAt: minutes(-4) });
    const edited = await post('edited', { scheduledAt: minutes(-3) });
    const free = await post('old words', { scheduledAt: minutes(-2), approval: 'not_needed' });
    let done = false;
    whilePublishing = async () => {
      if (done) return;
      done = true;
      await service.updatePost('biz', moved.id, { scheduledAt: minutes(60).toISOString() });
      await service.updatePost('biz', edited.id, { caption: 'nobody approved this' });
      await service.updatePost('biz', free.id, { caption: 'new words' });
    };
    await service.tick(NOW);
    expect(published).toEqual(['tok: first', 'tok: new words']);
    expect(await stored(moved.id)).toMatchObject({ status: 'scheduled' });
    expect(await stored(edited.id)).toMatchObject({ status: 'scheduled', approval: 'pending' });
  });

  it('two servers publish a post one time', async () => {
    await post('once');
    await Promise.all([service.tick(NOW), server().tick(NOW)]);
    expect(published).toEqual(['tok: once']);
  });

  it('publishes nothing for a deactivated business', async () => {
    const { id } = await post('x');
    suspended = ['biz'];
    await service.tick(NOW);
    expect(published).toEqual([]);
    expect((await stored(id)).status).toBe('scheduled');
  });

  it('an approval link is dead after the post changed, and a new link works', async () => {
    const { id } = await post('old words', { approval: 'pending' });
    const token = async () => (await approval.createLink('biz', id, '')).url.split('/').pop()!;
    const old = await token();
    expect(await approval.clientPage(old)).toContain('old words');
    await service.updatePost('biz', id, { caption: 'new words' });
    expect(await approval.clientPage(old)).toContain('expired or was already used');
    expect(await approval.clientDecide(old, 'approve', '', 'Priya')).toContain('expired or was already used');
    expect((await stored(id)).approval).toBe('pending');
    await service.tick(NOW);
    expect(published).toEqual([]);

    const fresh = await token();
    expect(await approval.clientPage(fresh)).toContain('new words');
    await approval.clientDecide(fresh, 'approve', '', 'Priya');
    await service.tick(new Date());
    expect(published).toEqual(['tok: new words']);
  });

  it('a rejected post goes back for approval after any edit, also a new time only', async () => {
    const { id } = await post('words', { approval: 'rejected', status: 'draft', scheduledAt: null });
    await service.updatePost('biz', id, { scheduledAt: new Date(Date.now() + 86_400_000).toISOString() });
    expect(await stored(id)).toMatchObject({ status: 'scheduled', approval: 'pending' });
  });

  it("another business's post id is 'not found'", async () => {
    const { id } = await post('mine', { status: 'draft' });
    const calls: Array<() => Promise<unknown>> = [
      () => service.updatePost('theirs', id, { caption: 'stolen' }),
      () => service.publishPostNow('theirs', id),
      () => service.deletePost('theirs', id),
      () => approval.createLink('theirs', id, ''),
      () => approval.decide('theirs', id, 'approve', 'x'),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow('Post not found');
    await expect(
      service.createPost('theirs', { platform: 'instagram', accountId: account.id, caption: 'x' }),
    ).rejects.toThrow('account not found');
    expect(await service.listPosts('theirs')).toEqual([]);
    expect(await stored(id)).toMatchObject({ caption: 'mine', status: 'draft' });
    expect(published).toEqual([]);
  });
});
