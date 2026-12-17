import { DataSource } from 'typeorm';
import { CampaignService } from './campaign.service';
import { Campaign, CampaignStatus } from './entities/campaign.entity';
import { CampaignRecipient, RecipientStatus } from './entities/campaign-recipient.entity';
import { ScheduledMessage, ScheduledMessageStatus } from './entities/scheduled-message.entity';
import { ContactConsent, ConsentStatus } from './entities/contact-consent.entity';
import { Conversation, ConversationStatus } from '../conversation/entities/conversation.entity';
import { hasDndTag, isOptInMessage, notDndSql } from '../conversation/dnd';
import { GrowthInboundService } from '../growth/growth-inbound.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

type Internals = { processCampaignDelivery(id: string): Promise<void>; checkScheduledJobs(): Promise<void> };

describe('opted-out contacts are not messaged by campaigns or scheduled messages (SQLite)', () => {
  let ds: DataSource;
  let service: CampaignService;
  let sendTextMessage: jest.Mock;
  let resolveContactPhone: jest.Mock;
  const OPTED_OUT_BY_WORKFLOW = '911111111111@c.us';
  const OPTED_OUT_BY_CONSENT = '912222222222@c.us';
  const SUBSCRIBED = '913333333333@c.us';

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Campaign, CampaignRecipient, ScheduledMessage, ContactConsent, Conversation],
      synchronize: true,
    });
    await ds.initialize();
    resolveContactPhone = jest.fn().mockResolvedValue(null);
    sendTextMessage = jest.fn().mockResolvedValue({ id: 'm' });
    service = new CampaignService(
      ds.getRepository(ScheduledMessage),
      ds.getRepository(Campaign),
      ds.getRepository(CampaignRecipient),
      ds.getRepository(ContactConsent),
      { findOne: jest.fn().mockResolvedValue(null) } as never,
      { mayUseSession: () => Promise.resolve(true), suspendedIds: () => Promise.resolve([]) } as never,
      {
        get: () => ({ sendTextMessage, resolveContactPhone, getStatus: () => 'ready' }),
        keys: () => ['sess'],
      } as never,
      ds.getRepository(Conversation),
      undefined,
      undefined,
      {
        getCached: (lid: string) => (lid === '5550' ? '914444444444' : undefined),
        lidsForPhone: (phone: string) => (phone === '914444444444' ? ['5550'] : []),
      } as never,
    );

    const conversations = ds.getRepository(Conversation);
    await conversations.save([
      conversations.create({
        businessId: 'biz',
        sessionId: 'sess',
        chatId: OPTED_OUT_BY_WORKFLOW,
        status: ConversationStatus.OPEN,
        tags: ['vip', 'dnd'],
      }),
      conversations.create({
        businessId: 'biz',
        sessionId: 'sess',
        chatId: SUBSCRIBED,
        status: ConversationStatus.OPEN,
        tags: ['vip'],
      }),
    ]);
    // Operators often record consent by plain number rather than the WhatsApp chat id.
    await ds.getRepository(ContactConsent).save({
      businessId: 'biz',
      waContactId: '912222222222',
      channel: 'whatsapp',
      status: ConsentStatus.OPTED_OUT,
    });
  });

  afterEach(async () => {
    await ds.destroy();
  });

  it('skips opted-out recipients and still sends to the rest', async () => {
    const campaign = await ds.getRepository(Campaign).save({
      businessId: 'biz',
      name: 'Diwali offer',
      sessionId: 'sess',
      messageContent: 'Offer!',
      status: CampaignStatus.RUNNING,
      ratePerMinute: 600,
    });
    await ds
      .getRepository(CampaignRecipient)
      .save(
        [OPTED_OUT_BY_WORKFLOW, OPTED_OUT_BY_CONSENT, SUBSCRIBED].map(chatId => ({ campaignId: campaign.id, chatId })),
      );

    jest.useFakeTimers({ doNotFake: ['Date', 'nextTick', 'setImmediate', 'queueMicrotask'] }); // no real send gap
    try {
      const delivery = (service as unknown as Internals).processCampaignDelivery(campaign.id);
      await jest.advanceTimersByTimeAsync(10_000);
      await delivery;
    } finally {
      jest.useRealTimers();
    }

    expect((sendTextMessage.mock.calls as unknown[][]).map(c => c[0])).toEqual([SUBSCRIBED]);
    const recipients = await ds.getRepository(CampaignRecipient).find();
    const byChat = Object.fromEntries(recipients.map(r => [r.chatId, r]));
    expect(byChat[OPTED_OUT_BY_WORKFLOW]).toMatchObject({ status: RecipientStatus.SKIPPED });
    expect(byChat[OPTED_OUT_BY_CONSENT]).toMatchObject({ status: RecipientStatus.SKIPPED });
    expect(byChat[SUBSCRIBED]).toMatchObject({ status: RecipientStatus.SENT });
    expect(await ds.getRepository(Campaign).findOneByOrFail({ id: campaign.id })).toMatchObject({
      status: CampaignStatus.COMPLETED,
      sentCount: 1,
      failedCount: 0,
    });
  });

  it('cancels a scheduled message to an opted-out contact', async () => {
    const scheduled = ds.getRepository(ScheduledMessage);
    await scheduled.save(
      [OPTED_OUT_BY_WORKFLOW, SUBSCRIBED].map(chatId => ({
        businessId: 'biz',
        sessionId: 'sess',
        chatId,
        content: 'Reminder',
        scheduledAt: new Date(Date.now() - 60_000),
      })),
    );

    await (service as unknown as Internals).checkScheduledJobs();

    expect((sendTextMessage.mock.calls as unknown[][]).map(c => c[0])).toEqual([SUBSCRIBED]);
    const byChat = Object.fromEntries((await scheduled.find()).map(m => [m.chatId, m]));
    expect(byChat[OPTED_OUT_BY_WORKFLOW]).toMatchObject({
      status: ScheduledMessageStatus.CANCELLED,
      errorMessage: 'Contact opted out (DND)',
    });
    expect(byChat[SUBSCRIBED]).toMatchObject({ status: ScheduledMessageStatus.SENT });
  });

  describe('someone WhatsApp shows under a phone number or a privacy id (@lid) (COMP-11)', () => {
    /** The customer writes `body` from `chatId`; auto-STOP handles it. */
    const says = async (chatId: string, body: string) => {
      let onStop: (ctx: object) => Promise<unknown> = () => Promise.resolve();
      const growth = new GrowthInboundService(
        {
          register: (id: string, _e: string, fn: typeof onStop) => ((onStop = id === 'growth-stop' ? fn : onStop), id),
        } as never,
        { findOne: () => Promise.resolve(null) } as never,
        {} as never,
        { findOne: () => Promise.resolve({ businessId: 'biz' }) } as never,
        ds.getRepository(ContactConsent),
        {} as never,
        {
          getOrCreateConversation: async (businessId: string, sessionId: string, id: string) => {
            const repo = ds.getRepository(Conversation);
            return (await repo.findOneBy({ chatId: id })) ?? repo.save({ businessId, sessionId, chatId: id, tags: [] });
          },
          updateConversation: (id: string, _b: string, patch: object) =>
            ds.getRepository(Conversation).update(id, patch),
        } as never,
        { sendText: () => Promise.resolve() } as never,
        {} as never,
        service,
      );
      growth.onModuleInit();
      await onStop({
        sessionId: 'sess',
        data: { chatId, body, kind: 'individual', timestamp: Math.floor(Date.now() / 1000) },
      });
    };
    const out = (chatId: string) => service.isOptedOut('biz', 'sess', chatId);

    it('a STOP from the privacy id counts for the number, and START from it ends both', async () => {
      resolveContactPhone.mockResolvedValue('916666666666');
      await says('7770@lid', 'STOP');
      resolveContactPhone.mockResolvedValue(null); // the number was learned at the STOP; nothing to ask later
      expect([await out('916666666666@c.us'), await out('7770@lid')]).toEqual([true, true]);
      resolveContactPhone.mockResolvedValue('916666666666');
      await says('7770@lid', 'START');
      expect([await out('916666666666@c.us'), await out('7770@lid')]).toEqual([false, false]);
    });

    it('an earlier STOP stored under one id counts for the other', async () => {
      await says('5550@lid', 'STOP');
      await ds.getRepository(ContactConsent).delete({ waContactId: '914444444444@c.us' });
      expect(await out('914444444444@c.us')).toBe(true);
      await says('914444444444@c.us', 'START');
      expect([await out('914444444444@c.us'), await out('5550@lid')]).toEqual([false, false]);
      await says('914444444444@c.us', 'STOP');
      expect(await out('5550@lid')).toBe(true);
    });

    it('an id nobody can resolve is stored as it is, not as a phone number', async () => {
      await says('8880@lid', 'STOP');
      const rows = await ds.getRepository(ContactConsent).find();
      expect(rows.map(r => r.waContactId).sort()).toEqual(['8880@lid', '912222222222']);
    });
  });

  it('the SQL filter matches the stored tags', async () => {
    const rows = await ds.getRepository(Conversation).createQueryBuilder('c').where(notDndSql('c')).getMany();
    expect(rows.map(r => r.chatId)).toEqual([SUBSCRIBED]);
  });
});

describe('DND helpers', () => {
  it.each([
    ['START', true],
    [' start! ', true],
    ['શરૂ', true],
    ['start the plan', false],
    ['restart', false],
  ])('%j is an opt-in → %s', (body, expected) => {
    expect(isOptInMessage(body)).toBe(expected);
  });

  it('reads the tag list', () => {
    expect(hasDndTag(['dnd'])).toBe(true);
    expect(hasDndTag(['dnd-team'])).toBe(false);
    expect(hasDndTag(null)).toBe(false);
  });
});
