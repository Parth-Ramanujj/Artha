import { DataSource } from 'typeorm';
import { AddSocialAutomation1788600000000 } from '../../database/migrations/1788600000000-AddSocialAutomation';
import { AddSocialAccountAiAutoReply1789600000000 } from '../../database/migrations/1789600000000-AddSocialAccountAiAutoReply';
import { AddSocialAccountSafety1791200000000 } from '../../database/migrations/1791200000000-AddSocialAccountSafety';
import { AddSocialReports1791400000000 } from '../../database/migrations/1791400000000-AddSocialReports';
import { AddSocialContentPlans1791500000000 } from '../../database/migrations/1791500000000-AddSocialContentPlans';
import { AddSocialPostApproval1791600000000 } from '../../database/migrations/1791600000000-AddSocialPostApproval';
import { AddSocialPostRecovery1792400000000 } from '../../database/migrations/1792400000000-AddSocialPostRecovery';
import { AddSocialCommentAgent1791800000000 } from '../../database/migrations/1791800000000-AddSocialCommentAgent';
import type { AiService } from '../ai/ai.service';
import { SocialAccount, SocialCommentLog, SocialCommentRule, SocialPost } from './entities/social-automation.entity';
import type { MetaGraphService } from './services/meta-graph.service';
import type { SocialAlertService } from './social-alert.service';
import { classifyComment, cleanAgentSettings, kbForNumberCheck } from './social-comment-agent';
import { SocialCommentAgentService } from './social-comment-agent.service';
import type { SocialSafetyService } from './social-safety.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

describe('classifyComment', () => {
  it.each([
    ['You idiot, this is rubbish', 'abusive'],
    ['Check my profile for followers 🔥', 'spam'],
    ['Earn 5000 daily, click the link https://x.co', 'spam'],
    ['Order not received yet, worst service', 'complaint'],
    ['Paisa pacha joie', 'complaint'],
    ['Price su chhe?', 'lead'],
    ['kitna ka hai ye', 'lead'],
    ['આ કેટલા નું છે', 'lead'],
    ['What time do you open on Sunday?', 'question'],
    ['Wow mast 😍', 'compliment'],
    ['@priya juo', 'other'],
  ])('%s → %s', (text, category) => {
    expect(classifyComment(text)).toBe(category);
  });
});

describe('agent settings', () => {
  it('cleans input: approval by default, hide spam on by default', () => {
    expect(cleanAgentSettings({ replyMode: 'x' as 'auto', knowledgeBase: '  Cakes from ₹500 ' })).toEqual({
      commentAgent: false,
      replyMode: 'approval',
      knowledgeBase: 'Cakes from ₹500',
      leadReply: undefined,
      leadDm: undefined,
      hideSpam: true,
      dmAgent: false,
      iceBreakers: [],
      leadsSheetId: undefined,
    });
  });
  it('reads "1,500" and "1,50,000" in the knowledge base as whole numbers', () => {
    expect(kbForNumberCheck('Cake ₹1,500, wedding 1,50,000')).toBe('Cake ₹1500, wedding 150000');
  });
});

describe('SocialCommentAgentService', () => {
  let ds: DataSource;
  let account: SocialAccount;
  let meta: { replyToComment: jest.Mock; sendPrivateReply: jest.Mock; hideComment: jest.Mock };
  let safety: { check: jest.Mock; record: jest.Mock };
  let alerts: { alert: jest.Mock };
  let complete: jest.Mock;
  let service: SocialCommentAgentService;
  let n = 0;
  const comment = (commentText: string) => ({
    platform: 'instagram' as const,
    commentId: `c${++n}`,
    postId: 'm1',
    commentText,
    fromUserId: 'u1',
    fromUserName: 'priya',
  });
  const setAgent = (s: object) =>
    Object.assign(account, {
      agentSettings: JSON.stringify({
        commentAgent: true,
        knowledgeBase: 'Chocolate cake ₹1,500. Open 10am to 9pm.',
        ...s,
      }),
    });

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
      new AddSocialAccountSafety1791200000000(),
      new AddSocialReports1791400000000(),
      new AddSocialContentPlans1791500000000(),
      new AddSocialPostApproval1791600000000(),
      new AddSocialPostRecovery1792400000000(),
      new AddSocialCommentAgent1791800000000(),
      new AddSocialCommentAgent1791800000000(), // idempotent
    ])
      await m.up(qr);
    account = await ds.getRepository(SocialAccount).save({
      businessId: 'b',
      platform: 'instagram',
      accountName: 'Cakes',
      accountId: '1784',
      accessToken: 'IGtok',
      pageId: '1784',
      metadata: '{}',
    });
    setAgent({});
    meta = {
      replyToComment: jest.fn().mockResolvedValue({ success: true, replyId: 'r1' }),
      sendPrivateReply: jest.fn().mockResolvedValue({ success: true }),
      hideComment: jest.fn().mockResolvedValue({ success: true }),
    };
    safety = { check: jest.fn().mockResolvedValue({ mode: 'live' }), record: jest.fn() };
    alerts = { alert: jest.fn().mockResolvedValue([]) };
    complete = jest.fn();
    service = new SocialCommentAgentService(
      ds.getRepository(SocialCommentLog),
      ds.getRepository(SocialAccount),
      meta as unknown as MetaGraphService,
      safety as unknown as SocialSafetyService,
      alerts as unknown as SocialAlertService,
      { complete } as unknown as AiService,
    );
  });

  afterEach(() => ds.destroy());

  it('hides spam (never deletes), alerts, and does not reply', async () => {
    const log = await service.handle(account, comment('Follow me for followers, check my profile'));
    expect(meta.hideComment).toHaveBeenCalledWith('instagram', log.commentId, 'IGtok');
    expect(log).toMatchObject({ status: 'moderated', category: 'spam', replied: false, accountId: account.id });
    expect(alerts.alert).toHaveBeenCalled();
    expect(meta.replyToComment).not.toHaveBeenCalled();
  });

  it('in dry run spam is only logged, not hidden', async () => {
    safety.check.mockResolvedValue({ mode: 'dry_run' });
    const log = await service.handle(account, comment('You idiot'));
    expect(meta.hideComment).not.toHaveBeenCalled();
    expect(log).toMatchObject({ status: 'ignored', error: 'Dry run: would hide (abusive)' });
  });

  it('never answers a complaint: escalates and alerts', async () => {
    const log = await service.handle(account, comment('My order was damaged, I want a refund'));
    expect(log).toMatchObject({ status: 'escalated', category: 'complaint', replied: false });
    expect(alerts.alert).toHaveBeenCalledWith(account, 'Complaint on a post: please answer', expect.any(String));
    expect(complete).not.toHaveBeenCalled();
    expect(meta.replyToComment).not.toHaveBeenCalled();
  });

  it('price question in approval mode: drafts the lead reply; sending also sends one private reply, once', async () => {
    const log = await service.handle(account, comment('Price su chhe?'));
    expect(log).toMatchObject({ status: 'pending', replyText: 'Thanks priya! We have sent you the details in DM 📩' });
    expect(meta.replyToComment).not.toHaveBeenCalled();

    const sent = await service.send('b', log.id);
    expect(sent).toMatchObject({ status: 'success', replied: true });
    expect(meta.replyToComment).toHaveBeenCalledWith('instagram', log.commentId, sent.replyText, 'IGtok');
    expect(meta.sendPrivateReply).toHaveBeenCalledTimes(1);
    expect(safety.check).toHaveBeenCalledWith(expect.objectContaining({ id: account.id }), 'comment_reply', {
      automated: false,
    });
    await expect(service.send('b', log.id)).rejects.toThrow('already answered');
    await expect(service.send('other-business', log.id)).rejects.toThrow('Comment not found');
  });

  it('auto mode answers a question from the knowledge base', async () => {
    setAgent({ replyMode: 'auto' });
    complete.mockResolvedValue({ content: '{"reply": "We are open 10am to 9pm, priya!"}' });
    const log = await service.handle(account, comment('What time do you open?'));
    expect(log).toMatchObject({ status: 'success', replied: true, replyText: 'We are open 10am to 9pm, priya!' });
    expect(meta.sendPrivateReply).not.toHaveBeenCalled();
  });

  it('an AI answer with a number not in the knowledge base is not sent; a person gets it', async () => {
    setAgent({ replyMode: 'auto' });
    complete.mockResolvedValue({ content: '{"reply": "It is ₹1,200 today only!"}' });
    const log = await service.handle(account, comment('What size is the cake?'));
    expect(log).toMatchObject({ status: 'escalated', replied: false });
    expect(meta.replyToComment).not.toHaveBeenCalled();
  });

  it('a question the knowledge base does not cover goes to a person', async () => {
    setAgent({ replyMode: 'auto' });
    complete.mockResolvedValue({ content: '{"reply": null}' });
    const log = await service.handle(account, comment('Do you have parking?'));
    expect(log).toMatchObject({ status: 'escalated', error: 'Not in the knowledge base: a person should answer' });
  });

  it('a person can answer an escalated comment, or dismiss it', async () => {
    complete.mockResolvedValue({ content: '{"reply": null}' });
    const a = await service.handle(account, comment('Do you have parking?'));
    const b = await service.handle(account, comment('Do you take cards?'));
    expect(await service.send('b', a.id, 'Yes, free parking in front!')).toMatchObject({ status: 'success' });
    expect(await service.dismiss('b', b.id)).toMatchObject({ status: 'ignored', error: 'Dismissed' });
    expect(await service.queue('b')).toEqual([]);
  });

  it('settings belong to Instagram/Facebook accounts of this business only', async () => {
    await service.saveSettings('b', account.id, { commentAgent: true, replyMode: 'auto' });
    expect(await service.getSettings('b', account.id)).toMatchObject({ commentAgent: true, replyMode: 'auto' });
    await expect(service.getSettings('other', account.id)).rejects.toThrow('Account not found');
  });
});
