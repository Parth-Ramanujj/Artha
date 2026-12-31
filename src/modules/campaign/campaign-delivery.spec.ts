import { DataSource, IsNull } from 'typeorm';
import { Conversation } from '../conversation/entities/conversation.entity';
import { CampaignService } from './campaign.service';
import { Campaign, CampaignStatus } from './entities/campaign.entity';
import { CampaignRecipient, RecipientStatus } from './entities/campaign-recipient.entity';
import { ContactConsent } from './entities/contact-consent.entity';
import { ScheduledMessage, ScheduledMessageStatus } from './entities/scheduled-message.entity';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const PEOPLE = ['919999999991', '919999999992', '919999999993'];

describe('campaign delivery', () => {
  let ds: DataSource;
  let service: CampaignService;
  let sends: string[];
  let planEnded = false;
  let suspended: string[] = [];
  let status = 'ready';
  let engine: object;
  const live = new Map([['sess', {}]]);

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['Date', 'nextTick', 'setImmediate', 'queueMicrotask'] }); // no real send gaps
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Campaign, CampaignRecipient, ScheduledMessage, ContactConsent, Conversation],
      synchronize: true,
    });
    await ds.initialize();
    sends = [];
    suspended = [];
    status = 'ready';
    engine = {
      getStatus: () => status,
      sendTextMessage: (_to: string, text: string) => {
        sends.push(text);
        return Promise.resolve({ id: 'm' });
      },
    };
    service = new CampaignService(
      ds.getRepository(ScheduledMessage),
      ds.getRepository(Campaign),
      ds.getRepository(CampaignRecipient),
      ds.getRepository(ContactConsent),
      { findOne: () => Promise.resolve({ id: 't1', sessionId: 'sess', body: 'Get 10% off' }) } as never,
      { mayUseSession: () => Promise.resolve(true), suspendedIds: () => Promise.resolve(suspended) } as never,
      { get: (id: string) => (live.has(id) ? engine : undefined), keys: () => live.keys() } as never,
      ds.getRepository(Conversation),
      undefined,
      undefined,
      undefined,
      undefined,
      { planEnded: () => Promise.resolve(planEnded) } as never,
    );
    planEnded = false;
  });

  afterEach(async () => {
    // A worker still between two sends must not outlive its test.
    await ds.getRepository(Campaign).update({ status: CampaignStatus.RUNNING }, { status: CampaignStatus.CANCELLED });
    const { workers } = service as unknown as { workers: Map<string, Promise<void>> };
    for (let i = 0; i < 100 && workers.size > 0; i++) await jest.advanceTimersByTimeAsync(1000);
    const left = workers.size;
    jest.useRealTimers();
    await ds.destroy();
    expect(left).toBe(0);
  });

  it('a deactivated business sends nothing until it is switched back on (COMP-02)', async () => {
    const id = await campaign();
    await ds
      .getRepository(Campaign)
      .update(id, { status: CampaignStatus.SCHEDULED, scheduledAt: new Date(Date.now() - 60_000) });
    suspended = ['biz'];
    await tick();
    expect(await statusOf(id)).toBe(CampaignStatus.SCHEDULED);
    expect(sends).toEqual([]);
    suspended = [];
    await tick();
    expect(await statusOf(id)).not.toBe(CampaignStatus.SCHEDULED);
  });

  it('after the sales hire ended, nothing scheduled goes out and a running campaign is paused', async () => {
    const running = await campaign();
    await service.startCampaign(running, 'biz');
    await sent(1);
    const scheduled = await campaign({ name: 'later' });
    const scheduledAt = new Date(Date.now() - 60_000);
    await ds.getRepository(Campaign).update(scheduled, { status: CampaignStatus.SCHEDULED, scheduledAt });
    await ds
      .getRepository(ScheduledMessage)
      .insert({ businessId: 'biz', sessionId: 'sess', chatId: PEOPLE[0], content: 'hi', scheduledAt });

    planEnded = true;
    await tick();
    await jest.advanceTimersByTimeAsync(5000);
    expect(sends).toHaveLength(1);
    expect(await statusOf(scheduled)).toBe(CampaignStatus.PAUSED);
    expect(await statusOf(running)).toBe(CampaignStatus.PAUSED);
    expect(await ds.getRepository(ScheduledMessage).find()).toMatchObject([
      { status: 'failed', errorMessage: "The sales agent's plan for this business has ended" },
    ]);

    // Hired again: the person starts it, and it goes on where it stopped.
    planEnded = false;
    await service.startCampaign(running, 'biz');
    await finished(running);
    expect(sends).toHaveLength(PEOPLE.length);
  });

  const tick = () => (service as unknown as { checkScheduledJobs(): Promise<void> }).checkScheduledJobs();
  const statusOf = async (id: string) => (await service.findOneCampaign(id, 'biz')).status;

  async function campaign(over: object = {}) {
    const c = await service.createCampaign('biz', {
      name: 'c',
      sessionId: 'sess',
      messageContent: 'hi',
      ratePerMinute: 60,
      ...over,
    });
    await service.addRecipients(c.id, 'biz', { chatIds: PEOPLE });
    return c.id;
  }

  /** Lets the worker send `count` messages; it then waits for its next turn. */
  async function sent(count: number) {
    for (let i = 0; i < 100 && sends.length < count; i++) await jest.advanceTimersByTimeAsync(10);
    expect(sends).toHaveLength(count);
  }

  async function finished(id: string) {
    for (let i = 0; i < 100 && (await statusOf(id)) !== CampaignStatus.COMPLETED; i++) {
      await jest.advanceTimersByTimeAsync(1000);
    }
    expect(await statusOf(id)).toBe(CampaignStatus.COMPLETED);
  }

  it('refuses a second start, so nobody is messaged twice', async () => {
    const id = await campaign();
    const starts = await Promise.allSettled([service.startCampaign(id, 'biz'), service.startCampaign(id, 'biz')]);
    expect(starts.filter(s => s.status === 'fulfilled')).toHaveLength(1);
    await finished(id);
    expect(sends).toHaveLength(3);
    expect((await service.findOneCampaign(id, 'biz')).sentCount).toBe(3);
  });

  it('sends once per person when paused and started again before the next send', async () => {
    const id = await campaign();
    await service.startCampaign(id, 'biz');
    await sent(1);
    await service.pauseCampaign(id, 'biz');
    await service.startCampaign(id, 'biz');
    await finished(id);
    expect(sends).toHaveLength(3);
  });

  it('sends the text the operator edited, not the stored template', async () => {
    const edited = await campaign({ templateId: 't1', messageContent: 'Get 20% off' });
    await service.startCampaign(edited, 'biz');
    await finished(edited);
    const untouched = await campaign({ templateId: 't1', messageContent: undefined });
    await service.startCampaign(untouched, 'biz');
    await finished(untouched);
    expect(sends).toEqual([...Array<string>(3).fill('Get 20% off'), ...Array<string>(3).fill('Get 10% off')]);
  });

  it('continues a running campaign after a restart, and lets a running one be cancelled', async () => {
    const id = await campaign();
    await ds.getRepository(Campaign).update(id, { status: CampaignStatus.RUNNING }); // the worker died with the server
    await tick();
    await tick();
    await finished(id);
    expect(sends).toHaveLength(3);

    const second = await campaign();
    await service.startCampaign(second, 'biz');
    await sent(4);
    expect((await service.cancelCampaign(second, 'biz')).status).toBe(CampaignStatus.CANCELLED);
    await jest.advanceTimersByTimeAsync(5000);
    expect(sends).toHaveLength(4);
    expect(await statusOf(second)).toBe(CampaignStatus.CANCELLED);
  });

  it('waits for a number that is still connecting instead of failing everyone', async () => {
    const id = await campaign();
    await service.startCampaign(id, 'biz');
    await sent(1);
    status = 'initializing';
    await jest.advanceTimersByTimeAsync(5000);
    await tick();
    expect((await service.getCampaignStats(id, 'biz')).statusBreakdown).toEqual({ sent: 1, pending: 2 });
    status = 'ready';
    await tick();
    await finished(id);
    expect(sends).toHaveLength(3);
  });

  it('keeps a delivered message as sent when saving its cost fails', async () => {
    const recordSend = jest.fn().mockRejectedValue(new Error('db busy'));
    Object.assign(service, { messageCosts: { recordSend } });
    Object.assign(engine, { sendTemplateMessage: jest.fn() }); // a Cloud API number: each message has a cost
    const id = await campaign();
    await service.startCampaign(id, 'biz');
    await finished(id);
    expect(recordSend).toHaveBeenCalledTimes(3);
    expect((await service.getCampaignStats(id, 'biz')).statusBreakdown).toEqual({ sent: 3 });
  });

  it('does not undo a delivery WhatsApp reported before the send was saved', async () => {
    const recipients = ds.getRepository(CampaignRecipient);
    const recordSend = jest.fn((m: { campaignId: string; chatId: string }) =>
      recipients.update({ campaignId: m.campaignId, chatId: m.chatId }, { status: RecipientStatus.DELIVERED }),
    );
    Object.assign(service, { messageCosts: { recordSend } });
    Object.assign(engine, { sendTemplateMessage: jest.fn() });
    const id = await campaign();
    await service.startCampaign(id, 'biz');
    await finished(id);
    expect((await service.getCampaignStats(id, 'biz')).statusBreakdown).toEqual({ delivered: 3 });
    expect(await recipients.countBy({ campaignId: id, sentAt: IsNull() })).toBe(0);
  });

  it('never leaves {{name}} in a message', async () => {
    const c = await service.createCampaign('biz', { name: 'c', sessionId: 'sess', messageContent: 'Hi {{name}}!' });
    await service.addRecipients(c.id, 'biz', { chatIds: PEOPLE.slice(0, 2), names: ['Priya', ''] });
    await ds.getRepository(Campaign).update(c.id, { ratePerMinute: 60 });
    await service.startCampaign(c.id, 'biz');
    await finished(c.id);
    expect(sends.sort()).toEqual(['Hi Priya!', 'Hi there!']);
  });

  it('lists messages still waiting before finished ones', async () => {
    const repo = ds.getRepository(ScheduledMessage);
    const row = (content: string, status: ScheduledMessageStatus, day: number) =>
      repo.save({
        businessId: 'biz',
        sessionId: 'sess',
        chatId: 'x@c.us',
        content,
        status,
        scheduledAt: new Date(Date.UTC(2030, 0, day)),
      });
    await row('old', ScheduledMessageStatus.SENT, 1);
    await row('waiting', ScheduledMessageStatus.PENDING, 2);
    await row('newer', ScheduledMessageStatus.SENT, 3);
    expect((await service.findScheduledMessages('biz', { limit: 2 })).map(m => m.content)).toEqual([
      'waiting',
      'newer',
    ]);
  });

  describe('scheduled queue', () => {
    const HOUR = 3_600_000;
    const queue = (sessionId: string, hoursLate: number, chatId = '919999999991@c.us') =>
      ds.getRepository(ScheduledMessage).save({
        businessId: 'biz',
        sessionId,
        chatId,
        content: sessionId,
        scheduledAt: new Date(Date.now() - hoursLate * HOUR),
      });

    it("sends a live number's message although many wait for an offline number", async () => {
      for (let i = 0; i < 25; i++) await queue('offline', 2, `9199999999${i + 10}@c.us`);
      await queue('sess', 1);
      await tick();
      expect(sends).toEqual(['sess']);
      expect(await service.findScheduledMessages('biz', { status: ScheduledMessageStatus.PENDING })).toHaveLength(25);
    });

    it('does not send a message that was cancelled while the batch before it went out', async () => {
      await queue('sess', 2);
      const second = await queue('sess', 1);
      const send = (engine as { sendTextMessage: (to: string, text: string) => Promise<unknown> }).sendTextMessage;
      Object.assign(engine, {
        sendTextMessage: async (to: string, text: string) => {
          if (!sends.length) await service.cancelScheduledMessage(second.id, 'biz');
          return send(to, text);
        },
      });
      await tick();
      expect(sends).toHaveLength(1);
      const row = await ds.getRepository(ScheduledMessage).findOneByOrFail({ id: second.id });
      expect(row.status).toBe(ScheduledMessageStatus.CANCELLED);
    });

    it('does not send a message again when the server stopped right after the send', async () => {
      const { id } = await queue('sess', 1);
      const repo = ds.getRepository(ScheduledMessage);
      const save = jest.spyOn(repo, 'save').mockRejectedValue(new Error('server stopped'));
      await tick().catch(() => undefined);
      save.mockRestore();
      await tick();
      expect(sends).toHaveLength(1);
      expect((await repo.findOneByOrFail({ id })).status).toBe(ScheduledMessageStatus.FAILED);
    });

    it('fails a message that is more than a day late instead of sending it', async () => {
      const { id } = await queue('sess', 25);
      await tick();
      expect(sends).toEqual([]);
      const row = await ds.getRepository(ScheduledMessage).findOneByOrFail({ id });
      expect(row.status).toBe(ScheduledMessageStatus.FAILED);
      expect(row.errorMessage).toMatch(/offline or the business was deactivated/);
    });

    it('starts a due campaign of a live number behind offline ones, and pauses one a day late', async () => {
      const repo = ds.getRepository(Campaign);
      const schedule = async (over: object, hoursLate: number) => {
        const id = await campaign(over);
        await repo.update(id, {
          status: CampaignStatus.SCHEDULED,
          scheduledAt: new Date(Date.now() - hoursLate * HOUR),
        });
        return id;
      };
      for (let i = 0; i < 6; i++) await schedule({ sessionId: 'offline' }, 2);
      const late = await schedule({}, 25);
      const due = await schedule({}, 1);
      await tick();
      expect(await statusOf(late)).toBe(CampaignStatus.PAUSED);
      await finished(due);
      expect(sends).toHaveLength(3);
    });
  });
});
