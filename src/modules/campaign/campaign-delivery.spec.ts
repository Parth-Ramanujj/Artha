import { DataSource } from 'typeorm';
import { Conversation } from '../conversation/entities/conversation.entity';
import { CampaignService } from './campaign.service';
import { Campaign, CampaignStatus } from './entities/campaign.entity';
import { CampaignRecipient } from './entities/campaign-recipient.entity';
import { ContactConsent } from './entities/contact-consent.entity';
import { ScheduledMessage, ScheduledMessageStatus } from './entities/scheduled-message.entity';

const PEOPLE = ['919999999991', '919999999992', '919999999993'];

describe('campaign delivery', () => {
  let ds: DataSource;
  let service: CampaignService;
  let sends: string[];
  let suspended: string[] = [];
  let engine: object;
  const live = new Map([['sess', {}]]);

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Campaign, CampaignRecipient, ScheduledMessage, ContactConsent, Conversation],
      synchronize: true,
    });
    await ds.initialize();
    sends = [];
    suspended = [];
    engine = {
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
    );
  });

  afterEach(() => ds.destroy());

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

  async function finished(id: string) {
    for (let i = 0; i < 100 && (await statusOf(id)) !== CampaignStatus.COMPLETED; i++) {
      await new Promise(r => setTimeout(r, 100));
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
  }, 20_000);

  it('sends once per person when paused and started again before the next send', async () => {
    const id = await campaign();
    await service.startCampaign(id, 'biz');
    await new Promise(r => setTimeout(r, 200));
    await service.pauseCampaign(id, 'biz');
    await service.startCampaign(id, 'biz');
    await finished(id);
    expect(sends).toHaveLength(3);
  }, 20_000);

  it('sends the text the operator edited, not the stored template', async () => {
    const edited = await campaign({ templateId: 't1', messageContent: 'Get 20% off' });
    await service.startCampaign(edited, 'biz');
    await finished(edited);
    const untouched = await campaign({ templateId: 't1', messageContent: undefined });
    await service.startCampaign(untouched, 'biz');
    await finished(untouched);
    expect(sends).toEqual([...Array<string>(3).fill('Get 20% off'), ...Array<string>(3).fill('Get 10% off')]);
  }, 20_000);

  it('continues a running campaign after a restart, and lets a running one be cancelled', async () => {
    const id = await campaign();
    await ds.getRepository(Campaign).update(id, { status: CampaignStatus.RUNNING }); // the worker died with the server
    await tick();
    await tick();
    await finished(id);
    expect(sends).toHaveLength(3);

    const second = await campaign();
    await service.startCampaign(second, 'biz');
    await new Promise(r => setTimeout(r, 200));
    expect((await service.cancelCampaign(second, 'biz')).status).toBe(CampaignStatus.CANCELLED);
    await new Promise(r => setTimeout(r, 1500));
    expect(sends).toHaveLength(4);
    expect(await statusOf(second)).toBe(CampaignStatus.CANCELLED);
  }, 20_000);

  it('keeps a delivered message as sent when saving its cost fails', async () => {
    const recordSend = jest.fn().mockRejectedValue(new Error('db busy'));
    Object.assign(service, { messageCosts: { recordSend } });
    Object.assign(engine, { sendTemplateMessage: jest.fn() }); // a Cloud API number: each message has a cost
    const id = await campaign();
    await service.startCampaign(id, 'biz');
    await finished(id);
    expect(recordSend).toHaveBeenCalledTimes(3);
    expect((await service.getCampaignStats(id, 'biz')).statusBreakdown).toEqual({ sent: 3 });
  }, 20_000);

  it('never leaves {{name}} in a message', async () => {
    const c = await service.createCampaign('biz', { name: 'c', sessionId: 'sess', messageContent: 'Hi {{name}}!' });
    await service.addRecipients(c.id, 'biz', { chatIds: PEOPLE.slice(0, 2), names: ['Priya', ''] });
    await ds.getRepository(Campaign).update(c.id, { ratePerMinute: 60 });
    await service.startCampaign(c.id, 'biz');
    await finished(c.id);
    expect(sends.sort()).toEqual(['Hi Priya!', 'Hi there!']);
  }, 20_000);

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

    it('fails a message that is more than a day late instead of sending it', async () => {
      const { id } = await queue('sess', 25);
      await tick();
      expect(sends).toEqual([]);
      const row = await ds.getRepository(ScheduledMessage).findOneByOrFail({ id });
      expect(row.status).toBe(ScheduledMessageStatus.FAILED);
      expect(row.errorMessage).toMatch(/offline/);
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
    }, 20_000);
  });
});
