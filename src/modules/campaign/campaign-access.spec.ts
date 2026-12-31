import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DataSource } from 'typeorm';
import type { ApiKey } from '../auth/entities/api-key.entity';
import { BusinessService } from '../business/business.service';
import { Business } from '../business/entities/business.entity';
import { ContactSegmentService } from '../conversation/contact-segment.service';
import { ContactSegment } from '../conversation/entities/contact-segment.entity';
import { Contact } from '../conversation/entities/contact.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { EngineType, Session } from '../session/entities/session.entity';
import { Template } from '../template/entities/template.entity';
import { CampaignAnalyticsController } from './campaign-analytics.controller';
import { CampaignController, ConsentController, ScheduledMessageController } from './campaign.controller';
import { CampaignService } from './campaign.service';
import { AddCampaignRecipientsDto } from './dto/campaign.dto';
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
        Contact,
        ContactConsent,
        ContactSegment,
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

  it('shows a key limited to one number only the campaigns of that number', async () => {
    const second = (await ds.getRepository(Session).save({ name: 'my-second-number', businessId: mine })).id;
    const onMine = (await campaigns.create({ name: 'a', sessionId: myNumber, messageContent: 'hi' }, me)).id;
    const onSecond = (await campaigns.create({ name: 'b', sessionId: second, messageContent: 'hi' }, me)).id;
    const limited = { ...me, allowedSessions: [myNumber], numberLimit: [myNumber] } as ApiKey;
    const all = (await analytics.getSummary(me as never)).totalCampaigns;
    expect((await analytics.getSummary(limited as never)).totalCampaigns).toBe(all - 1);
    expect(await analytics.getCampaignStats(limited as never, onMine)).toMatchObject({ campaign: { id: onMine } });
    await expect(analytics.getCampaignStats(limited as never, onSecond)).rejects.toThrow('not available to you');
  });

  it('works out the delivery rate from official numbers only', async () => {
    const sessions = ds.getRepository(Session);
    const biz = 'biz-rates';
    const official = (await sessions.save({ name: 'rate-official', businessId: biz, engineType: EngineType.CLOUD_API }))
      .id;
    const normal = (await sessions.save({ name: 'rate-normal', businessId: biz, engineType: EngineType.BAILEYS })).id;
    const repo = ds.getRepository(Campaign);
    await repo.save({ businessId: biz, name: 'o', sessionId: official, sentCount: 10, deliveredCount: 9 });
    await repo.save({ businessId: biz, name: 'n', sessionId: normal, sentCount: 90, failedCount: 2 });
    expect(await analytics.getSummary({ businessId: biz })).toMatchObject({
      totalSent: 100,
      totalDelivered: 9,
      totalFailed: 2,
      deliveryRate: 90,
      unmeasuredSent: 90,
    });
  });

  describe('recipients from a contact segment', () => {
    let segments: ContactSegmentService;
    const rows = (campaignId: string) =>
      ds.getRepository(CampaignRecipient).find({ where: { campaignId }, order: { chatId: 'ASC' } });
    const contact = (waContactId: string, over: Partial<Contact> = {}) =>
      ds.getRepository(Contact).save({ businessId: mine, waContactId, tags: ['vip'], ...over });
    const vip = async (businessId = mine) =>
      (await segments.create(businessId, { name: 'VIP', filters: { tags: ['vip'] } })).id;
    const many = async (n: number) => {
      const contacts = Array.from({ length: n }, (_, i) => ({
        businessId: mine,
        waContactId: `${917000000000 + i}@c.us`,
        tags: ['vip'],
      }));
      await ds.getRepository(Contact).save(contacts, { chunk: 500 });
    };

    beforeEach(() => {
      segments = new ContactSegmentService(ds.getRepository(ContactSegment), ds.getRepository(Contact));
      Object.assign(service, { segments });
    });

    it('adds its members of now with their names, next to pasted numbers, and nobody twice', async () => {
      await contact('919000000001@c.us', { name: ' Ravi ', phone: '9000000001' });
      await contact('+91 90000 00002', { name: 'Priya' }); // imported with the number as its id
      await contact('5550@lid', { name: 'Meena', phone: '919000000003' });
      await contact('919000000001', { name: 'Ravi again' });
      await contact('7770123456@lid', { name: 'Only a privacy id' });
      await contact('shop-20261218', { name: 'Not a number' });
      await contact('919000000009@c.us', { tags: ['other'] });
      await contact('919000000008@c.us', { businessId: theirs });
      const segmentId = await vip();
      const { id } = await campaigns.create(draft(myNumber), me);

      const both = { chatIds: ['919000000003', '919000000004'], names: ['Meena Shah', ''], segmentId };
      expect(await campaigns.addRecipients(id, both, me)).toEqual({ added: 4, withoutNumber: 2 });
      expect((await rows(id)).map(r => [r.chatId, r.contactName])).toEqual([
        ['919000000001@c.us', expect.stringMatching(/^Ravi( again)?$/)],
        ['919000000002@c.us', 'Priya'],
        ['919000000003@c.us', 'Meena Shah'],
        ['919000000004@c.us', null],
      ]);

      await contact('919000000005@c.us'); // joined later: not added by itself, but by adding the segment again
      expect((await campaigns.findOne(id, me)).totalRecipients).toBe(4);
      expect(await campaigns.addRecipients(id, { segmentId }, me)).toEqual({ added: 1, withoutNumber: 2 });
      expect((await campaigns.findOne(id, me)).totalRecipients).toBe(5);
    });

    it('adds the country code to an imported Indian number, and trusts the number WhatsApp gave over a typed one', async () => {
      const known: Record<string, string> = { '5550': '919000000003' };
      Object.assign(service, { lids: { getCached: (lid: string) => known[lid] ?? null, lidsForPhone: () => [] } });
      await contact('9000000001', { phone: '9000000001' });
      await contact('919000000001@c.us'); // the same person, from a chat
      await contact('090000 00002');
      await contact('5550@lid', { phone: '9000000099' });
      await contact('5551@lid', { phone: '9000000004' });
      await contact('+65 9123 4567'); // 10 digits, but with their country code
      await contact('6591234568@c.us');
      const { id } = await campaigns.create(draft(myNumber), me);
      expect(await campaigns.addRecipients(id, { segmentId: await vip() }, me)).toEqual({ added: 6, withoutNumber: 0 });
      expect((await rows(id)).map(r => r.chatId)).toEqual([
        '6591234567@c.us',
        '6591234568@c.us',
        '919000000001@c.us',
        '919000000002@c.us',
        '919000000003@c.us',
        '919000000004@c.us',
      ]);

      await consent.updateConsent('9000000001', { status: ConsentStatus.OPTED_OUT }, me); // under the imported id
      expect(await service.isOptedOut(mine, myNumber, '919000000001@c.us')).toBe(true);
    });

    it('still skips someone who opted out, when it is sent', async () => {
      await contact('919000000001@c.us', { name: 'Ravi' });
      await contact('919000000002@c.us', { name: 'Priya' });
      await consent.updateConsent('919000000001', { status: ConsentStatus.OPTED_OUT }, me);
      const { id } = await campaigns.create({ ...draft(myNumber), messageContent: 'Hi {{name}}' }, me);
      await campaigns.addRecipients(id, { segmentId: await vip() }, me);
      await campaigns.start(id, me);
      await until(id, CampaignStatus.COMPLETED);
      expect(engine.sendTextMessage.mock.calls).toEqual([['919000000002@c.us', 'Hi Priya']]);
      expect((await rows(id)).map(r => r.status)).toEqual(['skipped', 'sent']);
    });

    it('adds everyone of a large segment, and nobody when that passes the maximum', async () => {
      await many(10_000);
      const segmentId = await vip();
      const { id } = await campaigns.create(draft(myNumber), me);
      expect(await campaigns.addRecipients(id, { segmentId }, me)).toEqual({ added: 10_000, withoutNumber: 0 });
      expect(await ds.getRepository(CampaignRecipient).count()).toBe(10_000);

      const full = await saveCampaign({});
      await expect(campaigns.addRecipients(full, { segmentId }, me)).rejects.toThrow(
        'Maximum of 10000 recipients per campaign; nobody was added',
      );
      expect(await rows(full)).toHaveLength(1);
    });

    it("is refused for another business's segment, and for keys that may not open segments", async () => {
      await contact('919000000001@c.us');
      const own = await vip();
      const foreign = await vip(theirs);
      const id = (await campaigns.create(draft(myNumber), me)).id;
      await expect(campaigns.addRecipients(id, { segmentId: foreign }, me)).rejects.toThrow('Not authorized');

      const key = (over: object) => ({ ...me, allowedFeatures: ['campaigns', 'conversations'], ...over }) as ApiKey;
      for (const refused of [
        key({ allowedSessions: [myNumber] }), // a key limited to some numbers
        key({ allowedSessions: [myNumber], numberLimit: [myNumber] }),
        key({ allowedFeatures: ['campaigns'] }),
      ]) {
        await expect(campaigns.addRecipients(id, { segmentId: own }, refused)).rejects.toThrow('may not use contact');
      }
      expect(await rows(id)).toEqual([]);
      // What ApiKeyGuard makes of a customer key that was never limited: its business's numbers, no limit.
      const customer = key({ allowedSessions: [myNumber], numberLimit: null });
      expect(await campaigns.addRecipients(id, { segmentId: own }, customer)).toMatchObject({ added: 1 });
    });

    it('hides the recipient list from a key that may not open segments, and from one limited to other numbers', async () => {
      await contact('919000000001@c.us', { name: 'Ravi' });
      const limited = { ...me, allowedSessions: [myNumber], numberLimit: [myNumber] } as ApiKey;
      const elsewhere = { ...me, allowedSessions: ['other'], numberLimit: ['other'] } as ApiKey;
      const noContacts = { ...me, allowedFeatures: ['campaigns'] } as unknown as ApiKey;
      const { id } = await campaigns.create({ ...draft(myNumber), targetFilters: { city: 'Surat' } }, me);
      await campaigns.addRecipients(id, { chatIds: ['919000000002'] }, limited);
      expect(await campaigns.findRecipients(id, limited, {})).toHaveLength(1); // only pasted numbers so far
      expect(await campaigns.findRecipients(id, noContacts, {})).toHaveLength(1);
      await expect(campaigns.findRecipients(id, elsewhere, {})).rejects.toThrow('not available to you');

      await campaigns.addRecipients(id, { segmentId: await vip() }, me);
      await campaigns.update(id, { targetFilters: { city: 'Rajkot' } }, limited); // does not remove the mark
      expect((await campaigns.findOne(id, me)).targetFilters).toMatchObject({ city: 'Rajkot' });
      for (const key of [limited, noContacts]) {
        await expect(campaigns.findRecipients(id, key, {})).rejects.toThrow('may not see');
      }
      expect(await campaigns.findRecipients(id, me, {})).toHaveLength(2);
    });

    it('needs numbers or a segment in the request', async () => {
      const errors = async (body: object) =>
        (await validate(plainToInstance(AddCampaignRecipientsDto, body))).map(e => e.property);
      expect(await errors({})).toEqual(['chatIds']);
      expect(await errors({ segmentId: null })).toEqual(['segmentId']);
      expect(await errors({ segmentId: 's', chatIds: 'x' })).toEqual(['chatIds']);
      expect(await errors({ segmentId: 's' })).toEqual([]);
      expect(await errors({ chatIds: ['919000000001'] })).toEqual([]);
    });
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
