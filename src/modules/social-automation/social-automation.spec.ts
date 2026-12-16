import { ConflictException } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Test } from '@nestjs/testing';
import { extractComments } from './controllers/social-webhook.controller';
import {
  SocialAccount,
  SocialCommentLog,
  SocialMessage,
  SocialCommentRule,
  SocialPost,
} from './entities/social-automation.entity';
import { MetaGraphService } from './services/meta-graph.service';
import { findMatchingRule, SocialAutomationService } from './social-automation.service';
import { SocialSafetyService } from './social-safety.service';
import { SocialCommentAgentService } from './social-comment-agent.service';

const rule = (over: Partial<SocialCommentRule> = {}): SocialCommentRule =>
  ({
    id: 'r1',
    businessId: 'biz-1',
    name: 'Price',
    platform: 'all',
    postId: null,
    matchType: 'contains',
    keywords: JSON.stringify(['price', 'cost']),
    replyTemplates: JSON.stringify(['Hi {username}, check your DM!']),
    autoLike: true,
    autoDm: false,
    autoDmTemplate: null,
    useAi: false,
    aiPrompt: null,
    delaySeconds: 0,
    enabled: true,
    triggerCount: 0,
    ...over,
  }) as SocialCommentRule;

describe('findMatchingRule', () => {
  it('gives up on a regex that would freeze the server, and keeps other rules working', () => {
    const evil = rule({ id: 'evil', matchType: 'regex', keywords: '["(a+)+$"]' });
    const ok = rule({ id: 'ok', matchType: 'contains', keywords: '["price"]' });
    const started = Date.now();
    // 28 letters took over 4 s before the limit; every extra letter doubled it.
    expect(findMatchingRule([evil, ok], `price ${'a'.repeat(28)}!`, 'instagram')?.id).toBe('ok');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('matches contains / exact / regex / all, honouring platform and post filters', () => {
    expect(findMatchingRule([rule()], 'What is the PRICE?', 'instagram')?.id).toBe('r1');
    expect(findMatchingRule([rule({ matchType: 'exact' })], 'price please', 'instagram')).toBeNull();
    expect(findMatchingRule([rule({ matchType: 'exact' })], ' Price ', 'instagram')?.id).toBe('r1');
    expect(
      findMatchingRule([rule({ matchType: 'regex', keywords: '["^how much"]' })], 'How much?', 'facebook')?.id,
    ).toBe('r1');
    expect(findMatchingRule([rule({ matchType: 'regex', keywords: '["(bad"]' })], 'bad', 'facebook')).toBeNull();
    expect(findMatchingRule([rule({ matchType: 'all' })], 'anything', 'facebook')?.id).toBe('r1');
    expect(findMatchingRule([rule({ platform: 'facebook' })], 'price', 'instagram')).toBeNull();
    expect(findMatchingRule([rule({ postId: 'p1' })], 'price', 'instagram', 'p2')).toBeNull();
    expect(findMatchingRule([rule({ postId: 'p1' })], 'price', 'instagram', 'p1')?.id).toBe('r1');
    expect(findMatchingRule([rule({ enabled: false })], 'price', 'instagram')).toBeNull();
  });
});

describe('extractComments', () => {
  it('reads Instagram comments and Facebook feed comment adds only', () => {
    const ig = extractComments({
      object: 'instagram',
      entry: [
        {
          id: '178',
          changes: [
            {
              field: 'comments',
              value: { id: 'c1', text: 'price?', media: { id: 'm1' }, from: { id: 'u1', username: 'pooja' } },
            },
          ],
        },
      ],
    });
    expect(ig).toEqual([
      {
        platform: 'instagram',
        targetAccountId: '178',
        commentId: 'c1',
        commentText: 'price?',
        postId: 'm1',
        fromUserId: 'u1',
        fromUserName: 'pooja',
      },
    ]);

    const fb = extractComments({
      object: 'page',
      entry: [
        {
          id: '99',
          changes: [
            {
              field: 'feed',
              value: {
                item: 'comment',
                verb: 'add',
                comment_id: 'c2',
                message: 'hi',
                post_id: 'p',
                from: { id: 'u2', name: 'Raj' },
              },
            },
            { field: 'feed', value: { item: 'comment', verb: 'edited', comment_id: 'c3', message: 'x' } },
            { field: 'feed', value: { item: 'reaction', verb: 'add' } },
          ],
        },
      ],
    });
    expect(fb.map(c => c.commentId)).toEqual(['c2']);
    expect(extractComments({ object: 'whatsapp_business_account', entry: [] })).toEqual([]);
  });
});

describe('SocialAutomationService', () => {
  let service: SocialAutomationService;
  let account: Partial<SocialAccount> | null;
  const qb = {
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    getOne: jest.fn(() => Promise.resolve(account)),
  };
  const accountRepo = {
    createQueryBuilder: jest.fn(() => qb),
    findOne: jest.fn(),
    find: jest.fn(),
    count: jest.fn(),
    create: jest.fn((x: object) => ({ id: 'acc-1', ...x })),
    save: jest.fn((x: object) => Promise.resolve(x)),
    update: jest.fn(),
    delete: jest.fn(),
  };
  const postRepo = {
    findOne: jest.fn(),
    find: jest.fn(),
    update: jest.fn(),
    create: jest.fn((x: object) => ({ id: 'p1', ...x })),
    save: jest.fn((x: object) => Promise.resolve(x)),
  };
  const ruleRepo = { find: jest.fn(), increment: jest.fn() };
  const logRepo = {
    exists: jest.fn(),
    create: jest.fn((x: object) => ({ ...x })),
    save: jest.fn((x: object) => Promise.resolve(x)),
  };
  const safety = { check: jest.fn(() => Promise.resolve({ mode: 'live' })), record: jest.fn() };
  const commentAgent = { handle: jest.fn((_a: unknown, e: object) => Promise.resolve({ ...e, status: 'pending' })) };
  const meta = {
    verifyAccountToken: jest.fn(),
    connectAccount: jest.fn(),
    publishToInstagram: jest.fn(),
    publishToFacebook: jest.fn(),
    likeComment: jest.fn().mockResolvedValue({ success: true }),
    replyToComment: jest.fn().mockResolvedValue({ success: true, replyId: 'r' }),
    sendPrivateReply: jest.fn().mockResolvedValue({ success: true }),
  };

  const comment = {
    platform: 'instagram' as const,
    targetAccountId: '178',
    commentId: 'c1',
    commentText: 'price?',
    postId: 'm1',
    fromUserId: 'u1',
    fromUserName: 'pooja',
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    account = {
      id: 'acc-1',
      businessId: 'biz-1',
      platform: 'instagram',
      accountId: '178',
      pageId: '99',
      accessToken: 'tok',
      status: 'connected',
      accountName: 'Shop',
    };
    logRepo.exists.mockResolvedValue(false);
    ruleRepo.find.mockResolvedValue([rule()]);
    const moduleRef = await Test.createTestingModule({
      providers: [
        SocialAutomationService,
        { provide: getRepositoryToken(SocialAccount, 'data'), useValue: accountRepo },
        { provide: getRepositoryToken(SocialPost, 'data'), useValue: postRepo },
        { provide: getRepositoryToken(SocialCommentRule, 'data'), useValue: ruleRepo },
        { provide: getRepositoryToken(SocialCommentLog, 'data'), useValue: logRepo },
        { provide: getRepositoryToken(SocialMessage, 'data'), useValue: {} },
        { provide: MetaGraphService, useValue: meta },
        { provide: SocialSafetyService, useValue: safety },
        { provide: SocialCommentAgentService, useValue: commentAgent },
      ],
    }).compile();
    service = moduleRef.get(SocialAutomationService);
  });

  it('never likes a comment, even when an old rule has auto-like on (spec rule 0.2)', async () => {
    account!.platform = 'facebook';
    await service.handleIncomingComment({ ...comment, platform: 'facebook' });
    expect(meta.likeComment).not.toHaveBeenCalled();
    expect(meta.replyToComment).toHaveBeenCalled();
  });

  it('hands the comment to the comment agent when the account uses it, instead of the rules', async () => {
    account!.agentSettings = JSON.stringify({ commentAgent: true });
    const log = await service.handleIncomingComment(comment);
    expect(commentAgent.handle).toHaveBeenCalledWith(account, expect.objectContaining({ commentId: 'c1' }));
    expect(log).toMatchObject({ status: 'pending' });
    expect(ruleRepo.find).not.toHaveBeenCalled();
    expect(meta.replyToComment).not.toHaveBeenCalled();
  });

  it('replies to a matching comment with the business token, and skips the like on Instagram', async () => {
    const log = await service.handleIncomingComment(comment);
    expect(meta.replyToComment).toHaveBeenCalledWith('instagram', 'c1', 'Hi pooja, check your DM!', 'tok');
    expect(meta.likeComment).not.toHaveBeenCalled();
    expect(log).toMatchObject({ businessId: 'biz-1', replied: true, status: 'success' });
    expect(ruleRepo.increment).toHaveBeenCalledWith({ id: 'r1' }, 'triggerCount', 1);
  });

  it('holds a complaint for a person instead of auto-replying', async () => {
    const log = await service.handleIncomingComment({ ...comment, commentText: 'I want a refund now' });
    expect(meta.replyToComment).not.toHaveBeenCalled();
    expect(meta.sendPrivateReply).not.toHaveBeenCalled();
    expect(log).toMatchObject({ status: 'ignored', error: 'Held for a person: sensitive' });
    expect(safety.record).toHaveBeenCalledWith(
      expect.anything(),
      'escalated',
      expect.objectContaining({ mode: 'held' }),
    );
  });

  it('in dry-run keeps the drafted reply but sends nothing', async () => {
    safety.check.mockResolvedValueOnce({ mode: 'dry_run' });
    const log = await service.handleIncomingComment(comment);
    expect(meta.replyToComment).not.toHaveBeenCalled();
    expect(meta.sendPrivateReply).not.toHaveBeenCalled();
    expect(log).toMatchObject({ replied: false, replyText: 'Hi pooja, check your DM!', status: 'ignored' });
  });

  it('a scheduled post on a dry-run account goes back to draft unpublished', async () => {
    const due = {
      id: 'p1',
      businessId: 'biz-1',
      platform: 'instagram',
      status: 'scheduled',
      caption: 'c',
      mediaUrl: 'https://x/y.jpg',
      mediaType: 'IMAGE',
      accountId: null,
    };
    postRepo.find.mockResolvedValue([due]);
    postRepo.update.mockResolvedValue({ affected: 1 });
    safety.check.mockResolvedValueOnce({ mode: 'dry_run' });
    await service.tick();
    expect(safety.check).toHaveBeenCalledWith(expect.anything(), 'publish', { automated: true });
    expect(meta.publishToInstagram).not.toHaveBeenCalled();
    expect(postRepo.update).toHaveBeenCalledWith('p1', expect.objectContaining({ status: 'draft' }));
  });

  it('ignores comments for unknown accounts, our own comments and repeat deliveries', async () => {
    account = null;
    expect(await service.handleIncomingComment(comment)).toBeNull();

    account = {
      id: 'acc-1',
      businessId: 'biz-1',
      platform: 'instagram',
      accountId: '178',
      pageId: '99',
      accessToken: 'tok',
      status: 'connected',
    };
    expect(await service.handleIncomingComment({ ...comment, fromUserId: '178' })).toBeNull();

    logRepo.exists.mockResolvedValue(true);
    expect(await service.handleIncomingComment(comment)).toBeNull();
    expect(meta.replyToComment).not.toHaveBeenCalled();
  });

  it('refuses to publish a post that is already being published', async () => {
    postRepo.findOne.mockResolvedValue({ id: 'p1', businessId: 'biz-1', status: 'publishing', approval: 'not_needed' });
    postRepo.update.mockResolvedValue({ affected: 0 });
    await expect(service.publishPostNow('biz-1', 'p1')).rejects.toBeInstanceOf(ConflictException);
    expect(meta.publishToInstagram).not.toHaveBeenCalled();
  });

  it('publishes a claimed post and records the remote id', async () => {
    postRepo.findOne.mockResolvedValue({
      id: 'p1',
      businessId: 'biz-1',
      platform: 'instagram',
      status: 'draft',
      caption: 'c',
      mediaUrl: 'https://x/y.jpg',
      mediaType: 'IMAGE',
      accountId: null,
      approval: 'approved',
      placement: 'feed',
      altText: 'A cake',
    });
    postRepo.update.mockResolvedValue({ affected: 1 });
    meta.publishToInstagram.mockResolvedValue({
      success: true,
      remotePostId: 'ig1',
      permalink: 'https://instagram.com/p/ig1',
    });
    const post = await service.publishPostNow('biz-1', 'p1');
    expect(meta.publishToInstagram).toHaveBeenCalledWith('178', 'tok', 'https://x/y.jpg', 'c', 'IMAGE', {
      story: false,
      altText: 'A cake',
    });
    expect(post).toMatchObject({ status: 'published', remotePostId: 'ig1', accountId: 'acc-1' });
  });

  describe('approval before publishing', () => {
    const igPost = { platform: 'instagram' as const, caption: 'New cakes today', mediaUrl: 'https://x/y.jpg' };

    it('a new Instagram post waits for approval and cannot be published straight away', async () => {
      accountRepo.findOne.mockResolvedValue(account);
      const saved = await service.createPost('biz-1', igPost);
      expect(saved).toMatchObject({ approval: 'pending', status: 'draft', placement: 'feed' });
      await expect(service.createPost('biz-1', { ...igPost, publishNow: true })).rejects.toThrow('needs approval');
      expect(meta.publishToInstagram).not.toHaveBeenCalled();
    });

    it('no approval when the account turned it off, unless the caption is sensitive', async () => {
      accountRepo.findOne.mockResolvedValue({ ...account, requireApproval: false });
      expect(await service.createPost('biz-1', igPost)).toMatchObject({ approval: 'not_needed' });
      const offer = await service.createPost('biz-1', { ...igPost, caption: 'Flat 20% off this week' });
      expect(offer).toMatchObject({ approval: 'pending' });
      expect(offer.approvalNote).toContain('price, discount or offer');
    });

    it('publish now refuses a post that waits for approval or was sent back', async () => {
      postRepo.findOne.mockResolvedValue({ id: 'p1', businessId: 'biz-1', status: 'draft', approval: 'pending' });
      await expect(service.publishPostNow('biz-1', 'p1')).rejects.toThrow('waiting for approval');
      postRepo.findOne.mockResolvedValue({ id: 'p1', businessId: 'biz-1', status: 'draft', approval: 'rejected' });
      await expect(service.publishPostNow('biz-1', 'p1')).rejects.toThrow('Changes were asked');
      expect(postRepo.update).not.toHaveBeenCalled();
    });

    it('editing an approved post sends it back for approval', async () => {
      postRepo.findOne.mockResolvedValue({
        id: 'p1',
        businessId: 'biz-1',
        platform: 'instagram',
        accountId: 'acc-1',
        status: 'scheduled',
        scheduledAt: new Date('2027-01-01'),
        caption: 'Old',
        approval: 'approved',
        approvedBy: 'admin',
      });
      accountRepo.findOne.mockResolvedValue(account);
      const post = await service.updatePost('biz-1', 'p1', { caption: 'New words' });
      expect(post).toMatchObject({ approval: 'pending', approvedBy: null, status: 'scheduled' });
    });

    it('stories are Instagram only', async () => {
      await expect(
        service.createPost('biz-1', { ...igPost, platform: 'facebook', placement: 'story' }),
      ).rejects.toThrow('Stories can only be published to Instagram');
    });
  });

  it('rejects a second connection of the same Meta account', async () => {
    accountRepo.findOne.mockResolvedValue({ id: 'other' });
    await expect(
      service.createAccount('biz-2', { platform: 'instagram', accountId: '178', accessToken: 'x', pageId: '99' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
