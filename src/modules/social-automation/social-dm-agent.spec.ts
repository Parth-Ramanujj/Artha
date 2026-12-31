import { DataSource } from 'typeorm';
import { AddSocialAutomation1788600000000 } from '../../database/migrations/1788600000000-AddSocialAutomation';
import { AddSocialMessages1789400000000 } from '../../database/migrations/1789400000000-AddSocialMessages';
import { AddSocialAccountAiAutoReply1789600000000 } from '../../database/migrations/1789600000000-AddSocialAccountAiAutoReply';
import { AddSocialAccountSafety1791200000000 } from '../../database/migrations/1791200000000-AddSocialAccountSafety';
import { AddSocialReports1791400000000 } from '../../database/migrations/1791400000000-AddSocialReports';
import { AddSocialContentPlans1791500000000 } from '../../database/migrations/1791500000000-AddSocialContentPlans';
import { AddSocialPostApproval1791600000000 } from '../../database/migrations/1791600000000-AddSocialPostApproval';
import { AddSocialPostRecovery1792400000000 } from '../../database/migrations/1792400000000-AddSocialPostRecovery';
import { AddSocialCommentAgent1791800000000 } from '../../database/migrations/1791800000000-AddSocialCommentAgent';
import { AddSocialDmAgent1791900000000 } from '../../database/migrations/1791900000000-AddSocialDmAgent';
import type { AiService } from '../ai/ai.service';
import type { LeadService } from '../workflow/lead.service';
import { extractMessages } from './controllers/social-webhook.controller';
import {
  SocialAccount,
  SocialCommentLog,
  SocialCommentRule,
  SocialDmThread,
  SocialMessage,
  SocialPost,
} from './entities/social-automation.entity';
import { MetaGraphService } from './services/meta-graph.service';
import type { SocialAlertService } from './social-alert.service';
import type { SocialAutomationService } from './social-automation.service';
import { findPhone, SocialDmAgentService, TALK_TO_PERSON } from './social-dm-agent.service';
import { SocialInboxService } from './social-inbox.service';
import { SocialSafetyService } from './social-safety.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

describe('findPhone', () => {
  it.each([
    ['my number is 98765 43210', '9876543210'],
    ['+91-98765-43210 call me', '919876543210'],
    ['I need 2 cakes for 25 people', null],
  ])('%s → %s', (text, phone) => expect(findPhone(text)).toBe(phone));
});

describe('extractMessages postbacks', () => {
  it('reads a tapped ice breaker as the customer saying its title', () => {
    const [m] = extractMessages({
      object: 'instagram',
      entry: [
        {
          id: '1784',
          messaging: [
            { sender: { id: 'cust' }, recipient: { id: '1784' }, postback: { mid: 'p1', title: 'Delivery areas?' } },
          ],
        },
      ],
    });
    expect(m).toMatchObject({ mid: 'p1', text: 'Delivery areas?', senderId: 'cust' });
  });
});

describe('DM agent', () => {
  let ds: DataSource;
  let inbox: SocialInboxService;
  let account: SocialAccount;
  let complete: jest.Mock;
  let alert: jest.Mock;
  let send: jest.SpyInstance;
  let captureInboundLead: jest.Mock;
  let dmAutoReply: jest.Mock;
  let n = 0;
  const dm = (text: string) =>
    inbox.handleIncomingMessage({
      platform: 'instagram',
      targetAccountId: '1784',
      senderId: 'cust',
      recipientId: '1784',
      isEcho: false,
      mid: `m${++n}`,
      text,
    });
  const ai = (o: object) => complete.mockResolvedValueOnce({ content: JSON.stringify(o) });
  const thread = () => ds.getRepository(SocialDmThread).findOneByOrFail({ threadId: 'cust' });

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SocialAccount, SocialPost, SocialCommentRule, SocialCommentLog, SocialMessage, SocialDmThread],
    });
    await ds.initialize();
    const qr = ds.createQueryRunner();
    for (const m of [
      new AddSocialAutomation1788600000000(),
      new AddSocialMessages1789400000000(),
      new AddSocialAccountAiAutoReply1789600000000(),
      new AddSocialAccountSafety1791200000000(),
      new AddSocialReports1791400000000(),
      new AddSocialContentPlans1791500000000(),
      new AddSocialPostApproval1791600000000(),
      new AddSocialPostRecovery1792400000000(),
      new AddSocialCommentAgent1791800000000(),
      new AddSocialDmAgent1791900000000(),
      new AddSocialDmAgent1791900000000(), // idempotent
    ])
      await m.up(qr);
    account = await ds.getRepository(SocialAccount).save({
      businessId: 'b',
      platform: 'instagram',
      accountName: 'Cakes',
      accountId: '1784',
      accessToken: 'mock_token',
      pageId: '1784',
      metadata: '{}',
      agentSettings: JSON.stringify({ dmAgent: true, knowledgeBase: 'Chocolate cake ₹1,500. Delivery in Surat only.' }),
    });
    complete = jest.fn();
    alert = jest.fn().mockResolvedValue([]);
    captureInboundLead = jest.fn().mockResolvedValue({ lead: { id: 'l1' }, created: false });
    dmAutoReply = jest.fn().mockResolvedValue({ reply: 'old rule', delaySeconds: 0 });
    const meta = new MetaGraphService();
    send = jest.spyOn(meta, 'sendMessage');
    const safety = new SocialSafetyService(ds.getRepository(SocialMessage), ds.getRepository(SocialCommentLog));
    const agent = new SocialDmAgentService(
      ds.getRepository(SocialDmThread),
      safety,
      { alert } as unknown as SocialAlertService,
      { complete } as unknown as AiService,
      { captureInboundLead } as unknown as LeadService,
    );
    inbox = new SocialInboxService(
      ds.getRepository(SocialAccount),
      ds.getRepository(SocialMessage),
      meta,
      { noteUnmatchedAccount: jest.fn(), dmAutoReply } as unknown as SocialAutomationService,
      safety,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      agent,
    );
  });

  afterEach(() => ds.destroy());

  it('answers from the knowledge base with a "talk to a person" button, and collects the lead', async () => {
    ai({ reply: 'Chocolate cake is ₹1500. May I have your name?', name: null, requirement: 'chocolate cake' });
    await dm('chocolate cake price?');
    expect(send).toHaveBeenCalledWith('1784', 'cust', 'Chocolate cake is ₹1500. May I have your name?', 'mock_token', [
      TALK_TO_PERSON,
    ]);
    expect(dmAutoReply).not.toHaveBeenCalled();

    ai({
      reply: 'Thanks Priya! We will call you.',
      name: 'Priya',
      requirement: 'chocolate cake for Sunday',
      hot: true,
    });
    await dm('Priya, 98765 43210');
    expect(await thread()).toMatchObject({
      mode: 'bot',
      leadName: 'Priya',
      leadPhone: '9876543210',
      requirement: 'chocolate cake for Sunday',
    });
    expect(captureInboundLead).toHaveBeenLastCalledWith(
      expect.objectContaining({ customerName: 'Priya', customerPhone: '9876543210', chatId: 'ig:cust' }),
    );
    expect(alert).toHaveBeenCalledWith(expect.anything(), 'Hot lead in DMs', expect.any(String));

    // The hot-lead alert goes once per chat.
    ai({ reply: 'Sure!', hot: true });
    await dm('ok thanks');
    expect((alert.mock.calls as unknown[][]).filter(c => c[1] === 'Hot lead in DMs')).toHaveLength(1);
  });

  it('an AI outage keeps the chat with the bot; the same message is answered once it is back (REL-10)', async () => {
    const event = {
      platform: 'instagram' as const,
      targetAccountId: '1784',
      senderId: 'cust',
      recipientId: '1784',
      isEcho: false,
      mid: 'down1',
      text: 'cake price?',
    };
    complete.mockRejectedValueOnce(new Error('timeout'));
    await expect(inbox.handleIncomingMessage(event)).rejects.toThrow('timeout');
    expect((await thread()).mode).toBe('bot');
    expect(send).not.toHaveBeenCalled();

    expect(await inbox.handleIncomingMessage(event)).toBeNull(); // Meta delivers it again: nothing happens
    ai({ reply: 'Chocolate cake is ₹1500.' });
    await inbox.handleIncomingMessage(event, { again: true });
    expect(send).toHaveBeenCalledTimes(1);
    await inbox.handleIncomingMessage(event, { again: true }); // already answered
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('after the last try a person is told, and the bot stays on', async () => {
    complete.mockRejectedValue(new Error('timeout'));
    const event = { platform: 'instagram' as const, targetAccountId: '1784', senderId: 'cust', recipientId: '1784' };
    await inbox.handleIncomingMessage({ ...event, isEcho: false, mid: 'l1', text: 'hi' }, { last: true });
    expect(alert).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('AI is not working'), 'cust: hi');
    expect((await thread()).mode).toBe('bot');
  });

  it('a made-up number is never sent: the chat goes to a person with an alert', async () => {
    ai({ reply: 'Today 20% off, only ₹1,200!' });
    await dm('any offer?');
    expect(send).not.toHaveBeenCalled();
    expect(await thread()).toMatchObject({ mode: 'human', reason: 'not in the knowledge base' });
    expect(alert).toHaveBeenCalledWith(expect.anything(), 'A DM needs you', expect.stringContaining('any offer?'));

    // The bot stays quiet in that chat until a person gives it back.
    await dm('hello?');
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['stop', 'stopped', 'customer said stop'],
    ['I want to talk to a human', 'human', 'asked for a person'],
    ['I want a refund, the cake was bad', 'human', 'sensitive topic'],
  ])('"%s" stops the bot (%s) without an AI answer', async (text, mode, reason) => {
    await dm(text);
    expect(await thread()).toMatchObject({ mode, reason });
    expect(complete).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalled();
  });

  it('a person can give a handed-off chat back, but never an opted-out one', async () => {
    const agent = (inbox as unknown as { dmAgent: SocialDmAgentService }).dmAgent;
    await dm('talk to a person please');
    const t = await thread();
    expect(await agent.waiting('b')).toHaveLength(1);
    expect(await agent.resume('b', t.id)).toMatchObject({ mode: 'bot', reason: null });
    await expect(agent.resume('other', t.id)).rejects.toThrow('Chat not found');
    await dm('stop');
    await expect(agent.resume('b', t.id)).rejects.toThrow('opted out');
  });

  it('a "stop" sent while the bot is still writing is kept, and no automated message follows it', async () => {
    complete.mockImplementationOnce(async () => {
      await dm('stop');
      return { content: JSON.stringify({ reply: 'Chocolate cake is ₹1500.', name: 'Priya' }) };
    });
    await dm('cake price?');
    expect(await thread()).toMatchObject({ mode: 'stopped', leadName: 'Priya' });
    expect(send).not.toHaveBeenCalled();

    await expect(inbox.sendMessage('b', account.id, 'cust', 'Diwali offer')).rejects.toThrow('opted out');
    expect(await inbox.broadcastAudience('b', 'instagram')).toEqual([]);
    await inbox.sendMessage('b', account.id, 'cust', 'Hi, this is Ravi', { automated: false });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('with the DM agent off, the older auto-reply rules answer as before', async () => {
    await ds.getRepository(SocialAccount).update(account.id, { agentSettings: '{}' });
    await dm('price?');
    expect(dmAutoReply).toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();

    await dm('stop');
    expect(await inbox.broadcastAudience('b', 'instagram')).toEqual([]);
  });
});
