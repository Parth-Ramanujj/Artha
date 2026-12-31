import { AddSocialCommentAgent1791800000000 } from '../../database/migrations/1791800000000-AddSocialCommentAgent';
import { DataSource } from 'typeorm';
import { AddSocialAutomation1788600000000 } from '../../database/migrations/1788600000000-AddSocialAutomation';
import { AddSocialAccountAiAutoReply1789600000000 } from '../../database/migrations/1789600000000-AddSocialAccountAiAutoReply';
import { AddSocialPostOptions1790300000000 } from '../../database/migrations/1790300000000-AddSocialPostOptions';
import { AddSocialAccountSafety1791200000000 } from '../../database/migrations/1791200000000-AddSocialAccountSafety';
import { AddSocialReports1791400000000 } from '../../database/migrations/1791400000000-AddSocialReports';
import { AddSocialContentPlans1791500000000 } from '../../database/migrations/1791500000000-AddSocialContentPlans';
import { AddSocialPostApproval1791600000000 } from '../../database/migrations/1791600000000-AddSocialPostApproval';
import { AddSocialPostRecovery1792400000000 } from '../../database/migrations/1792400000000-AddSocialPostRecovery';
import type { AuditService } from '../audit/audit.service';
import { AuditAction } from '../audit/entities/audit-log.entity';
import { SocialAccount, SocialCommentLog, SocialCommentRule, SocialPost } from './entities/social-automation.entity';
import { initialApproval, sensitiveReasons } from './social-approval';
import { SocialApprovalService } from './social-approval.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

describe('sensitiveReasons', () => {
  it('catches prices, health claims, guarantees, politics and paid partnerships, in English, Hindi and Gujarati', () => {
    expect(sensitiveReasons('Only ₹499 today')).toHaveLength(1);
    expect(sensitiveReasons('આ ઓફર ફક્ત આજે')[0]).toContain('price');
    expect(sensitiveReasons('Cures diabetes naturally')[0]).toContain('health');
    expect(sensitiveReasons('100% guaranteed results')[0]).toContain('promises');
    expect(sensitiveReasons('Vote for us')[0]).toContain('politics');
    expect(sensitiveReasons('Our collab with @chef')[0]).toContain('paid partnership');
  });
  it('lets ordinary captions through ("aap" is "you" in Gujarati and Hindi, not a party)', () => {
    expect(sensitiveReasons('Aap sau ne Navratri ni shubhkamna! Navi design aavi gai')).toEqual([]);
  });
  it('Meta posts need approval by default; other platforms only when sensitive', () => {
    expect(initialApproval('instagram', 'Hi', null).approval).toBe('pending');
    expect(initialApproval('instagram', 'Hi', { requireApproval: false }).approval).toBe('not_needed');
    expect(initialApproval('telegram', 'Hi', null).approval).toBe('not_needed');
    expect(initialApproval('telegram', 'Free delivery', null).approval).toBe('pending');
  });
});

describe('SocialApprovalService', () => {
  let ds: DataSource;
  let post: SocialPost;
  let audit: { log: jest.Mock };
  let service: SocialApprovalService;
  const NOW = new Date('2027-01-10T10:00:00Z');

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SocialAccount, SocialPost, SocialCommentRule, SocialCommentLog],
    });
    await ds.initialize();
    const qr = ds.createQueryRunner();
    for (const m of [
      new AddSocialAutomation1788600000000(),
      new AddSocialAccountAiAutoReply1789600000000(),
      new AddSocialPostOptions1790300000000(),
      new AddSocialAccountSafety1791200000000(),
      new AddSocialReports1791400000000(),
      new AddSocialContentPlans1791500000000(),
      new AddSocialPostApproval1791600000000(),
      new AddSocialPostRecovery1792400000000(),
      new AddSocialPostApproval1791600000000(), // idempotent
      new AddSocialCommentAgent1791800000000(),
    ])
      await m.up(qr);
    const account = await ds.getRepository(SocialAccount).save({
      businessId: 'b',
      platform: 'instagram',
      accountName: 'Cakes',
      accountId: '1784',
      accessToken: 'IG',
      pageId: '1784',
      metadata: '{}',
    });
    expect(account.requireApproval).toBe(true);
    post = await ds.getRepository(SocialPost).save({
      businessId: 'b',
      accountId: account.id,
      platform: 'instagram',
      caption: 'New <cakes>',
      mediaUrl: 'https://cdn.example/c.jpg',
      approval: 'pending',
    });
    audit = { log: jest.fn() };
    process.env.BASE_URL = 'https://api.example';
    service = new SocialApprovalService(
      ds.getRepository(SocialPost),
      ds.getRepository(SocialAccount),
      audit as unknown as AuditService,
    );
  });

  afterEach(async () => {
    delete process.env.BASE_URL;
    await ds.destroy();
  });

  it('a post made before this change keeps publishing (approval not_needed)', async () => {
    const old = await ds
      .getRepository(SocialPost)
      .save({ businessId: 'b', platform: 'instagram', caption: 'x', mediaUrl: '' });
    expect(old.approval).toBe('not_needed');
  });

  it('approve records who and audits it; reject needs a note', async () => {
    await expect(service.decide('b', post.id, 'reject', 'admin')).rejects.toThrow('Say what should change');
    const approved = await service.decide('b', post.id, 'approve', 'admin');
    expect(approved).toMatchObject({ approval: 'approved', approvedBy: 'admin' });
    expect(audit.log).toHaveBeenCalledWith(AuditAction.SOCIAL_POST_APPROVAL, {
      businessId: 'b',
      metadata: { postId: post.id, platform: 'instagram', decision: 'approve', by: 'admin', via: 'dashboard' },
    });
    await expect(service.decide('other', post.id, 'approve', 'x')).rejects.toThrow('Post not found');
  });

  it('a decision on an older version of the post is refused, and a link alone does not make it older', async () => {
    const posts = ds.getRepository(SocialPost);
    await posts.update(post.id, { updatedAt: new Date('2027-01-10T09:00:00.123Z') });
    const seen = (await posts.findOneByOrFail({ id: post.id })).updatedAt.toISOString();
    await service.createLink('b', post.id, '', NOW);
    const older = service.decide(
      'b',
      post.id,
      'approve',
      'admin',
      undefined,
      'dashboard',
      undefined,
      '2027-01-10T08:00:00Z',
    );
    await expect(older).rejects.toThrow('The post changed since you opened it. Read it again, then decide.');
    expect((await posts.findOneByOrFail({ id: post.id })).approval).toBe('pending');
    const now = await service.decide('b', post.id, 'approve', 'admin', undefined, 'dashboard', undefined, seen);
    expect(now.approval).toBe('approved');
    expect(now.updatedAt).toEqual((await posts.findOneByOrFail({ id: post.id })).updatedAt); // for a next decision
  });

  it('two decisions at the same moment: the first one counts', async () => {
    const both = await Promise.allSettled([
      service.decide('b', post.id, 'approve', 'one'),
      service.decide('b', post.id, 'reject', 'two', 'Other photo'),
    ]);
    expect(both.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('an edit between reading the post and saving the decision stops it', async () => {
    const posts = ds.getRepository(SocialPost);
    jest.spyOn(posts, 'findOne').mockImplementationOnce(async () => {
      const read = await posts.findOneByOrFail({ id: post.id });
      await posts.update(post.id, { caption: 'Other words' });
      return read;
    });
    await expect(service.decide('b', post.id, 'approve', 'admin')).rejects.toThrow('changed in the meantime');
  });

  it('client link: shows the post escaped, works once, and only the hash is stored', async () => {
    const { url } = await service.createLink('b', post.id, '', NOW);
    const token = url.split('/').pop()!;
    expect(url).toBe(`https://api.example/api/social-automation/webhook/approve/${token}`);
    const stored = await ds
      .getRepository(SocialPost)
      .createQueryBuilder('p')
      .addSelect('p.approvalTokenHash')
      .where('p.id = :id', { id: post.id })
      .getOne();
    expect(stored?.approvalTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored?.approvalTokenHash).not.toContain(token);

    const html = await service.clientPage(token, NOW);
    expect(html).toContain('New &lt;cakes&gt;');
    expect(html).toContain('Cakes · Post');

    expect(await service.clientDecide(token, 'reject', '', 'Priya', NOW)).toContain('write what should change');
    expect(await service.clientDecide(token, 'approve', '', 'Priya', NOW)).toContain('approved');
    const after = await ds.getRepository(SocialPost).findOneByOrFail({ id: post.id });
    expect(after).toMatchObject({ approval: 'approved', approvedBy: 'client: Priya', approvalTokenExpiresAt: null });
    expect(await service.clientPage(token, NOW)).toContain('expired or was already used');
  });

  it('a link stops working after 7 days and a wrong token shows nothing', async () => {
    const { url } = await service.createLink('b', post.id, '', NOW);
    const token = url.split('/').pop()!;
    expect(await service.clientPage(token, new Date(NOW.getTime() + 8 * 86_400_000))).toContain('expired');
    expect(await service.clientPage('x'.repeat(43), NOW)).toContain('expired');
  });

  it('the queue lists pending and sent-back posts of this business only', async () => {
    await service.decide('b', post.id, 'reject', 'admin', 'Use the new photo');
    const queue = await service.queue('b');
    expect(queue.map(p => [p.approval, p.approvalNote])).toEqual([['rejected', 'Use the new photo']]);
    expect(await service.queue('other')).toEqual([]);
  });

  it('a decision is refused when the link was cancelled while the client had the page open (SEC-04)', async () => {
    const { url } = await service.createLink('b', post.id, '', NOW);
    const token = url.split('/').pop()!;
    const read = jest.spyOn(service as unknown as { byToken: () => Promise<SocialPost> }, 'byToken');
    read.mockResolvedValue(post); // read before the edit
    await ds.getRepository(SocialPost).update(post.id, { caption: 'Other', approvalTokenHash: null });
    await expect(service.clientDecide(token, 'approve', '', 'Priya', NOW)).rejects.toThrow('changed in the meantime');
    expect((await ds.getRepository(SocialPost).findOneByOrFail({ id: post.id })).approval).toBe('pending');
  });
});
