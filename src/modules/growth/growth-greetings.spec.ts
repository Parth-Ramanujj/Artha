import { DataSource } from 'typeorm';
import { CampaignService } from '../campaign/campaign.service';
import { ConsentStatus, ContactConsent } from '../campaign/entities/contact-consent.entity';
import { Contact } from '../conversation/entities/contact.entity';
import { Conversation, ConversationStatus } from '../conversation/entities/conversation.entity';
import { Deal, DealStage } from '../conversation/entities/deal.entity';
import { Feedback } from '../conversation/entities/feedback.entity';
import { Message } from '../message/entities/message.entity';
import { Session } from '../session/entities/session.entity';
import { Lead, LeadTemperature } from '../workflow/entities/lead.entity';
import { GrowthGreetingLog, GrowthSettings } from './entities/growth.entity';
import { localDay } from './growth-rules';
import { GrowthSchedulerService } from './growth-scheduler.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const DAY = 86_400_000;
const NOW = new Date();
// A zone where it is about noon now, so that no test runs across local midnight.
const offset = NOW.getUTCHours() - 12;
const ZONE = `Etc/GMT${offset < 0 ? '' : '+'}${offset}`;
const TODAY = localDay(ZONE, NOW).monthDay;

/** The real scheduler, opt-out check and tables; only WhatsApp and the AI are fakes. */
describe('greetings and the daily summary', () => {
  let ds: DataSource;
  let sends: Array<{ sessionId: string; chatId: string; text: string }>;
  let failFor: string | null;
  let ai: { complete: jest.Mock };
  let suspended: string[];

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['Date', 'nextTick', 'setImmediate', 'queueMicrotask'] });
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        Contact,
        ContactConsent,
        Conversation,
        Deal,
        Feedback,
        GrowthGreetingLog,
        GrowthSettings,
        Lead,
        Message,
        Session,
      ],
      synchronize: true,
    });
    await ds.initialize();
    sends = [];
    failFor = null;
    suspended = [];
    ai = { complete: jest.fn().mockResolvedValue({ content: ' A good day. ' }) };
  });

  afterEach(async () => {
    jest.useRealTimers();
    await ds.destroy();
  });

  function scheduler() {
    const campaigns = new CampaignService(
      {} as never,
      {} as never,
      {} as never,
      ds.getRepository(ContactConsent),
      {} as never,
      {} as never,
      {} as never,
      ds.getRepository(Conversation),
    );
    return new GrowthSchedulerService(
      ds.getRepository(GrowthSettings),
      ds.getRepository(GrowthGreetingLog),
      ds.getRepository(Contact),
      ds.getRepository(Conversation),
      ds.getRepository(Lead),
      ds.getRepository(Deal),
      ds.getRepository(Feedback),
      ds.getRepository(Message),
      ds.getRepository(Session),
      {
        sendText: (sessionId: string, m: { chatId: string; text: string }) => {
          if (m.chatId === failFor) return Promise.reject(new Error('no connection'));
          return Promise.resolve(sends.push({ sessionId, ...m }));
        },
      } as never,
      campaigns,
      ai as never,
      { get: () => ({ getStatus: () => 'ready' }) } as never,
      { suspendedIds: () => Promise.resolve(suspended) } as never,
    );
  }

  /** Greetings that became due a minute ago. */
  const settings = (over: Partial<GrowthSettings> = {}) =>
    ds.getRepository(GrowthSettings).save({
      businessId: 'biz',
      sessionId: 'sess',
      timezone: ZONE,
      greetingsEnabled: true,
      greetingTime: '00:01',
      greetingsNextRunAt: new Date(NOW.getTime() - 60_000),
      birthdayText: 'Happy birthday {name}',
      anniversaryText: 'Happy anniversary {name}',
      winbackText: 'We miss you {name}',
      ...over,
    });
  const birthday = (n: number, over: Partial<Contact> = {}) =>
    ds.getRepository(Contact).save({
      businessId: 'biz',
      waContactId: `91999999999${n}@c.us`,
      name: `P${n}`,
      birthday: TODAY,
      ...over,
    });
  const quietChat = (n: number, daysAgo: number, over: Partial<Conversation> = {}) =>
    ds.getRepository(Conversation).save({
      businessId: 'biz',
      sessionId: 'sess',
      chatId: `91888888888${n}@c.us`,
      lastMessageAt: new Date(NOW.getTime() - daysAgo * DAY),
      ...over,
    });
  /** Moves the fake clock until the work ends, so the gap between two sends costs no time. */
  async function finish<T>(work: Promise<T>): Promise<T> {
    let done = false;
    const end = work.finally(() => (done = true));
    end.catch(() => undefined); // the caller gets the error from the return
    while (!done) await jest.advanceTimersByTimeAsync(1500);
    return end;
  }
  const to = () => sends.map(s => s.chatId.replace('@c.us', '')).sort();
  const dueAgain = () =>
    ds.getRepository(GrowthSettings).update({ businessId: 'biz' }, { greetingsNextRunAt: new Date(NOW.getTime() - 1) });

  it("greets today's birthdays and anniversaries of this business by name", async () => {
    await settings();
    await birthday(1);
    await birthday(2, { birthday: null, anniversary: TODAY, name: null });
    await birthday(3, { birthday: TODAY === '01-01' ? '01-02' : '01-01' });
    await birthday(4, { businessId: 'theirs' });
    await finish(scheduler().tick(NOW));
    expect(sends).toEqual([
      { sessionId: 'sess', chatId: '919999999991@c.us', text: 'Happy birthday P1' },
      { sessionId: 'sess', chatId: '919999999992@c.us', text: 'Happy anniversary there' },
    ]);
  });

  it('skips people who opted out, by STOP in the chat or by a consent record, and says so in the log', async () => {
    await settings();
    for (const n of [1, 2, 3]) await birthday(n);
    await quietChat(0, 0, { chatId: '919999999991@c.us', tags: ['dnd'] });
    await ds.getRepository(ContactConsent).save({
      businessId: 'biz',
      waContactId: '919999999992',
      channel: 'whatsapp',
      status: ConsentStatus.OPTED_OUT,
    });
    await finish(scheduler().tick(NOW));
    expect(to()).toEqual(['919999999993']);
    expect(await ds.getRepository(GrowthGreetingLog).countBy({ status: 'skipped', error: 'Opted out' })).toBe(2);
  });

  it('stops at the daily cap, counting what already went out today', async () => {
    await settings({ dailySendCap: 2 });
    await ds
      .getRepository(GrowthGreetingLog)
      .save({ businessId: 'biz', chatId: 'x', kind: 'winback', periodKey: 'p', status: 'sent' });
    for (const n of [1, 2, 3]) await birthday(n);
    await finish(scheduler().tick(NOW));
    expect(sends).toHaveLength(1);
    await dueAgain();
    await finish(scheduler().tick(NOW));
    expect(sends).toHaveLength(1);
  });

  it('never greets a person twice: not on a second run, not when two servers run at once', async () => {
    await settings();
    await birthday(1);
    await birthday(2);
    await finish(Promise.all([scheduler().tick(NOW), scheduler().tick(NOW)]));
    expect(to()).toEqual(['919999999991', '919999999992']);
    await dueAgain();
    await finish(scheduler().tick(NOW));
    expect(sends).toHaveLength(2);
  });

  it('when two runs overlap, the log row is the claim: one message per person', async () => {
    const s = await settings();
    await birthday(1);
    await finish(Promise.all([scheduler().runGreetings(s, NOW), scheduler().runGreetings(s, NOW)]));
    expect(to()).toEqual(['919999999991']);
  });

  it('a retry sends only to the person whose greeting failed', async () => {
    await settings();
    await birthday(1);
    await birthday(2);
    failFor = '919999999992@c.us';
    await finish(scheduler().tick(NOW));
    expect(to()).toEqual(['919999999991']);
    failFor = null;
    await dueAgain();
    await finish(scheduler().tick(NOW));
    expect(to()).toEqual(['919999999991', '919999999992']);
  });

  it('wins back only chats that went quiet inside the window, once per silence', async () => {
    await settings({ winbackDays: 10 });
    await quietChat(1, 5); // still active
    await quietChat(2, 15, { chatName: 'Asha' });
    await quietChat(3, 60); // too long ago
    await quietChat(4, 15, { tags: ['dnd'] });
    await quietChat(5, 15, { chatId: '1203630@g.us' });
    await quietChat(6, 15, { sessionId: 'other-number' });
    await finish(scheduler().tick(NOW));
    expect(sends).toEqual([{ sessionId: 'sess', chatId: '918888888882@c.us', text: 'We miss you Asha' }]);
    await dueAgain();
    await finish(scheduler().tick(NOW));
    expect(sends).toHaveLength(1);
  });

  it('sends nothing for a deactivated business', async () => {
    await settings();
    await birthday(1);
    suspended = ['biz'];
    await finish(scheduler().tick(NOW));
    expect(sends).toEqual([]);
  });

  describe('daily summary', () => {
    const summary = () =>
      settings({
        greetingsEnabled: false,
        summaryEnabled: true,
        ownerPhone: '917777777777',
        summaryTime: '00:01',
        summaryNextRunAt: new Date(NOW.getTime() - 60_000),
      });

    it('goes to the owner once, even with two servers', async () => {
      await summary();
      await finish(Promise.all([scheduler().tick(NOW), scheduler().tick(NOW)]));
      await finish(scheduler().tick(NOW));
      expect(sends).toEqual([{ sessionId: 'sess', chatId: '917777777777@c.us', text: 'A good day.' }]);
    });

    it("has this business's numbers only, and goes out in plain form when the AI is down", async () => {
      const s = await summary();
      const deal = (businessId: string) => ({
        businessId,
        title: 'd',
        contactName: 'c',
        contactPhone: '1',
        amount: 500,
        stage: DealStage.WON,
      });
      await ds.getRepository(Deal).save([deal('biz'), deal('theirs')]);
      await ds.getRepository(Lead).save({
        leadNumber: 'L1',
        businessId: 'biz',
        chatId: 'x',
        customerPhone: '91',
        customerName: 'Hot lead',
        mainService: 'a',
        selectedService: 'b',
        pincode: '1',
        temperature: LeadTemperature.HOT,
      });
      await quietChat(1, 1, {
        chatName: 'Waiting customer',
        status: ConversationStatus.PENDING,
        lastInboundAt: new Date(NOW.getTime() - DAY),
        tags: ['complaint'],
      });
      ai.complete.mockRejectedValue(new Error('AI is down'));
      const { text, facts } = await scheduler().composeSummary(s, new Date());
      expect(facts).toMatchObject({ newLeads: 1, dealsWon: 1, wonAmount: 500, complaints: 1 });
      expect(text).toContain('Deals won: 1');
      expect(text).toContain('1. Hot lead');
      expect(text).toContain('2. Waiting customer');
    });

    it('keeps the reason when it cannot be sent', async () => {
      await summary();
      failFor = '917777777777@c.us';
      await finish(scheduler().tick(NOW));
      const s = await ds.getRepository(GrowthSettings).findOneByOrFail({ businessId: 'biz' });
      expect(s.summaryLastError).toBe('no connection');
      expect(s.summaryNextRunAt!.getTime()).toBeGreaterThan(NOW.getTime());
    });
  });
});
