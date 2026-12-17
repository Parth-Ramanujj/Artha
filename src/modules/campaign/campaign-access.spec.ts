import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { ApiKey } from '../auth/entities/api-key.entity';
import { BusinessService } from '../business/business.service';
import { Business } from '../business/entities/business.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { Session } from '../session/entities/session.entity';
import { Template } from '../template/entities/template.entity';
import { CampaignAnalyticsController } from './campaign-analytics.controller';
import { CampaignController, ConsentController, ScheduledMessageController } from './campaign.controller';
import { CampaignService } from './campaign.service';
import { CampaignRecipient, RecipientStatus } from './entities/campaign-recipient.entity';
import { Campaign, CampaignStatus } from './entities/campaign.entity';
import { ConsentStatus, ContactConsent } from './entities/contact-consent.entity';
import { ScheduledMessage, ScheduledMessageStatus } from './entities/scheduled-message.entity';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const CHAT = '919999999991@c.us';
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString();

/** Real services and controllers on SQLite; only the WhatsApp engine and the wallet are fakes. */
describe('campaigns and scheduled messages stay inside their own business', () => {
  let ds: DataSource;
  let service: CampaignService;
  let scheduled: ScheduledMessageController;
  let campaigns: CampaignController;
  let consent: ConsentController;
  let analytics: CampaignAnalyticsController;
  let mine: string;
  let theirs: string;
  let myNumber: string;
  let theirNumber: string;
  let me: ApiKey;
  let other: ApiKey;
  let engine: { getStatus: () => string; sendTextMessage: jest.Mock; sendTemplateMessage?: jest.Mock };
  let wallet: { canAfford: jest.Mock; notify: jest.Mock };

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['Date', 'nextTick', 'setImmediate', 'queueMicrotask'] }); // no real send gaps
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        Business,
        Campaign,
        CampaignRecipient,
        ContactConsent,
        Conversation,
        ScheduledMessage,
        Session,
        Template,
      ],
      synchronize: true,
    });
    await ds.initialize();
    const businesses = new BusinessService(
      ds.getRepository(Business),
      {} as never,
      {} as never,
      ds.getRepository(Session),
    );
    await businesses.getOrCreateDefaultBusiness();
    mine = (await businesses.create({ name: 'Mine' })).id;
    theirs = (await businesses.create({ name: 'Theirs' })).id;
    const number = async (name: string, businessId: string) =>
      (await ds.getRepository(Session).save({ name, businessId })).id;
    myNumber = await number('my-number', mine);
    theirNumber = await number('their-number', theirs);
    me = { id: 'k1', businessId: mine, allowedSessions: null } as unknown as ApiKey;
    other = { id: 'k2', businessId: theirs, allowedSessions: null } as unknown as ApiKey;

    engine = { getStatus: () => 'ready', sendTextMessage: jest.fn().mockResolvedValue({ id: 'm' }) };
    wallet = { canAfford: jest.fn().mockResolvedValue({ ok: true }), notify: jest.fn() };
    service = new CampaignService(
      ds.getRepository(ScheduledMessage),
      ds.getRepository(Campaign),
      ds.getRepository(CampaignRecipient),
      ds.getRepository(ContactConsent),
      ds.getRepository(Template),
      businesses,
      { get: () => engine, keys: () => [myNumber, theirNumber] } as never, // both numbers are online
      ds.getRepository(Conversation),
      undefined,
      wallet as never,
    );
    scheduled = new ScheduledMessageController(service, businesses);
    campaigns = new CampaignController(service, businesses);
    consent = new ConsentController(service);
    analytics = new CampaignAnalyticsController(service);
  });

  afterEach(async () => {
    jest.useRealTimers();
    await ds.destroy();
  });

  const message = (sessionId: string) => ({ sessionId, chatId: CHAT, content: 'hi', scheduledAt: tomorrow() });
  const draft = (sessionId: string) => ({ name: 'c', sessionId, messageContent: 'hi' });
  const tick = () => (service as unknown as { checkScheduledJobs(): Promise<void> }).checkScheduledJobs();
  const past = () => new Date(Date.now() - 60_000);
  const saveCampaign = async (over: object) => {
    const c = await ds.getRepository(Campaign).save({ businessId: mine, ...draft(myNumber), ...over });
    await ds.getRepository(CampaignRecipient).save({ campaignId: c.id, chatId: CHAT });
    return c.id;
  };
  const statusOf = async (id: string) => (await ds.getRepository(Campaign).findOneByOrFail({ id })).status;
  async function until(id: string, status: CampaignStatus) {
    for (let i = 0; i < 100 && (await statusOf(id)) !== status; i++) await jest.advanceTimersByTimeAsync(1000);
    expect(await statusOf(id)).toBe(status);
  }

  it('counts only its own campaigns for a business, and all of them for the owner key', async () => {
    await saveCampaign({ sentCount: 3 });
    await saveCampaign({ businessId: theirs, sentCount: 4 });
    expect(await analytics.getSummary(me as never)).toMatchObject({ totalCampaigns: 1, totalSent: 3 });
    expect(await analytics.getSummary({})).toMatchObject({ totalCampaigns: 2, totalSent: 7 });
  });

  describe("another business's WhatsApp number is refused", () => {
    it('when a message is scheduled', async () => {
      await expect(scheduled.create(message(theirNumber), me)).rejects.toThrow('not available to you');
      expect(await ds.getRepository(ScheduledMessage).count()).toBe(0);
      expect(await scheduled.create(message(myNumber), me)).toMatchObject({ businessId: mine, createdBy: 'k1' });
    });

    it('when a campaign is created', async () => {
      await expect(campaigns.create(draft(theirNumber), me)).rejects.toThrow('not available to you');
      expect(await ds.getRepository(Campaign).count()).toBe(0);
      expect(await campaigns.create(draft(myNumber), me)).toMatchObject({ businessId: mine, status: 'draft' });
    });

    it('when the key is limited to other numbers of its own business', async () => {
      const limited = { ...me, allowedSessions: ['some-other-number'] } as ApiKey;
      await expect(scheduled.create(message(myNumber), limited)).rejects.toThrow('not available to you');
      await expect(campaigns.create(draft(myNumber), limited)).rejects.toThrow('not available to you');
    });

    it('when a saved campaign with that number is started, by hand or by its schedule', async () => {
      const id = await saveCampaign({ sessionId: theirNumber });
      await expect(campaigns.start(id, me)).rejects.toThrow('not available to this business');
      expect(await statusOf(id)).toBe(CampaignStatus.DRAFT);

      const planned = await saveCampaign({
        sessionId: theirNumber,
        status: CampaignStatus.SCHEDULED,
        scheduledAt: past(),
      });
      await tick();
      expect(await statusOf(planned)).toBe(CampaignStatus.PAUSED);
      expect(engine.sendTextMessage).not.toHaveBeenCalled();
    });

    it('when a saved scheduled message with that number is due', async () => {
      const repo = ds.getRepository(ScheduledMessage);
      const row = { businessId: mine, chatId: CHAT, scheduledAt: past() };
      const bad = await repo.save({ ...row, sessionId: theirNumber, content: 'bad' });
      const good = await repo.save({ ...row, sessionId: myNumber, content: 'good' });
      await tick();
      expect(await repo.findOneByOrFail({ id: bad.id })).toMatchObject({
        status: ScheduledMessageStatus.FAILED,
        errorMessage: 'That WhatsApp number is not available to this business',
      });
      expect(await repo.findOneByOrFail({ id: good.id })).toMatchObject({ status: ScheduledMessageStatus.SENT });
      expect(engine.sendTextMessage.mock.calls).toEqual([[CHAT, 'good']]);
    });

    it("and so is a template that belongs to another business's number", async () => {
      const template = (sessionId: string) =>
        ds.getRepository(Template).save({ name: `t-${sessionId}`, sessionId, body: 'secret offer' });
      const [foreign, own] = [await template(theirNumber), await template(myNumber)];
      const withTemplate = (templateId: string) => ({ name: 'c', sessionId: myNumber, templateId });
      await expect(campaigns.create(withTemplate(foreign.id), me)).rejects.toThrow('Template not found');
      const { id } = await campaigns.create(withTemplate(own.id), me);
      await expect(campaigns.update(id, { templateId: foreign.id }, me)).rejects.toThrow('Template not found');
    });
  });

  it("every route with another business's campaign id is refused and changes nothing", async () => {
    const id = await saveCampaign({});
    const calls: Array<() => Promise<unknown>> = [
      () => campaigns.findOne(id, other),
      () => campaigns.update(id, { name: 'stolen' }, other),
      () => campaigns.start(id, other),
      () => campaigns.schedule(id, { scheduledAt: tomorrow() }, other),
      () => campaigns.pause(id, other),
      () => campaigns.cancelCampaign(id, other),
      () => campaigns.remove(id, other),
      () => campaigns.addRecipients(id, { chatIds: ['918888888888'] }, other),
      () => campaigns.findRecipients(id, other, {}),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow('Not authorized');
    await expect(analytics.getCampaignStats(other as never, id)).rejects.toThrow('Campaign not found');
    expect(await analytics.getCampaignStats({}, id)).toMatchObject({ campaign: { id }, totalRecipients: 1 }); // the owner
    expect(await campaigns.findAll(other, {})).toEqual([]);
    expect(await analytics.getSummary(other as never)).toMatchObject({ totalCampaigns: 0 });
    expect(await campaigns.findOne(id, me)).toMatchObject({ name: 'c', status: 'draft' });
    expect(await campaigns.findRecipients(id, me, {})).toHaveLength(1);
  });

  it('another business can neither see nor cancel a scheduled message, and only a waiting one can be cancelled', async () => {
    const { id } = await scheduled.create(message(myNumber), me);
    expect(await scheduled.findAll(other, {})).toEqual([]);
    await expect(scheduled.cancel(id, other)).rejects.toThrow('Not authorized');
    await expect(scheduled.cancel('missing', me)).rejects.toThrow('not found');
    expect(await scheduled.cancel(id, me)).toMatchObject({ status: 'cancelled' });
    await expect(scheduled.cancel(id, me)).rejects.toThrow('Only pending');
    await expect(scheduled.create({ ...message(myNumber), scheduledAt: past().toISOString() }, me)).rejects.toThrow(
      'in the future',
    );
  });

  it('consent belongs to one business, and an opt-out there stops only its own sends', async () => {
    await consent.updateConsent(CHAT, { status: ConsentStatus.OPTED_OUT }, me);
    expect(await consent.getConsent(CHAT, me)).toMatchObject({ status: 'opted_out' });
    expect(await consent.getConsent(CHAT, other)).toEqual({ status: 'unknown', waContactId: CHAT });
    expect(await consent.findAll(other, {})).toEqual([]);
    expect(await service.isOptedOut(mine, myNumber, CHAT)).toBe(true);
    expect(await service.isOptedOut(theirs, theirNumber, CHAT)).toBe(false);
    await consent.updateConsent(CHAT, { status: ConsentStatus.OPTED_IN, source: 'form' }, me);
    expect(await service.isOptedOut(mine, myNumber, CHAT)).toBe(false);
  });

  it('a draft can be changed, scheduled and cancelled; a scheduled one is no longer editable', async () => {
    const { id } = await campaigns.create(draft(myNumber), me);
    await expect(campaigns.schedule(id, { scheduledAt: tomorrow() }, me)).rejects.toThrow('no recipients');
    await expect(campaigns.start(id, me)).rejects.toThrow('no recipients');
    // The same number typed in three ways is one person.
    expect(await campaigns.addRecipients(id, { chatIds: ['+91 99999 99991', CHAT, '919999999991', 'x'] }, me)).toEqual({
      added: 1,
    });
    expect(await campaigns.update(id, { name: 'new', messageContent: 'new text', ratePerMinute: 5 }, me)).toMatchObject(
      { name: 'new', messageContent: 'new text', ratePerMinute: 5 },
    );
    await expect(campaigns.schedule(id, { scheduledAt: past().toISOString() }, me)).rejects.toThrow('in the future');
    expect(await campaigns.schedule(id, { scheduledAt: tomorrow() }, me)).toMatchObject({
      status: 'scheduled',
      totalRecipients: 1,
    });
    await expect(campaigns.update(id, { name: 'late' }, me)).rejects.toThrow('Only draft');
    await expect(campaigns.remove(id, me)).rejects.toThrow('Only draft');
    await expect(campaigns.pause(id, me)).rejects.toThrow('Only running');
    await campaigns.cancelCampaign(id, me);
    await expect(campaigns.start(id, me)).rejects.toThrow('cancelled');
    await expect(campaigns.cancelCampaign(id, me)).rejects.toThrow(BadRequestException);
    expect(await analytics.getCampaignStats(me as never, id)).toMatchObject({ statusBreakdown: { pending: 1 } });
  });

  it('deleting a draft also deletes its recipients', async () => {
    const id = await saveCampaign({});
    await campaigns.remove(id, me);
    expect(await ds.getRepository(CampaignRecipient).count()).toBe(0);
  });

  describe('approved Meta templates', () => {
    const messageOptions = { metaTemplate: { name: 'offer', language: 'en', category: 'marketing' } };
    const rowOf = (campaignId: string) => ds.getRepository(CampaignRecipient).findOneByOrFail({ campaignId });

    it('pauses before the send when the wallet is too low, and the person stays waiting', async () => {
      engine.sendTemplateMessage = jest.fn().mockResolvedValue({ id: 'm' });
      wallet.canAfford.mockResolvedValue({ ok: false, reason: 'Add money' });
      const id = await saveCampaign({ messageContent: null, messageOptions });
      await campaigns.start(id, me);
      await until(id, CampaignStatus.PAUSED);
      expect(engine.sendTemplateMessage).not.toHaveBeenCalled();
      expect(wallet.notify).toHaveBeenCalledWith(mine, expect.stringContaining('wallet'), 'c: Add money');
      expect((await rowOf(id)).status).toBe(RecipientStatus.PENDING);
    });

    it('fails with a clear reason on a number that cannot send them', async () => {
      const id = await saveCampaign({ messageContent: null, messageOptions });
      await campaigns.start(id, me);
      await until(id, CampaignStatus.COMPLETED);
      expect(await rowOf(id)).toMatchObject({
        status: RecipientStatus.FAILED,
        errorMessage: expect.stringContaining('Cloud API only') as string,
      });
    });
  });
});
