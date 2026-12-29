import { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { join } from 'path';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, EntityTarget, In, ObjectLiteral } from 'typeorm';
import { StorageService } from '../../common/storage/storage.service';
import { applyGlobalValidation } from '../../config/app-validation';
import { BaileysStoredMessage } from '../../engine/adapters/baileys-stored-message.entity';
import { LidMapping } from '../../engine/identity/lid-mapping.entity';
import { AiCallingService } from '../ai-calling/ai-calling.service';
import { ChatArchiveMessage } from '../chat-archive/entities/chat-archive-message.entity';
import { ChatArchive } from '../chat-archive/entities/chat-archive.entity';
import { AiCall, AiCallOutcome, AiCallStatus } from '../ai-calling/entities/ai-call.entity';
import { OWN_BUSINESS_KEY, REQUIRED_ROLE_KEY, UNSCOPED_KEY } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { Business } from '../business/entities/business.entity';
import { CampaignRecipient } from '../campaign/entities/campaign-recipient.entity';
import { Campaign } from '../campaign/entities/campaign.entity';
import { ConsentStatus, ContactConsent } from '../campaign/entities/contact-consent.entity';
import { ScheduledMessage } from '../campaign/entities/scheduled-message.entity';
import { ShopifyCheckout } from '../commerce/entities/shopify.entity';
import { ConversationService } from '../conversation/conversation.service';
import { ContactSegment } from '../conversation/entities/contact-segment.entity';
import { Contact } from '../conversation/entities/contact.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { Deal, DealStage } from '../conversation/entities/deal.entity';
import { Feedback } from '../conversation/entities/feedback.entity';
import { FollowupAttempt } from '../conversation/entities/followup-attempt.entity';
import { FollowupRule } from '../conversation/entities/followup-rule.entity';
import { Notification } from '../conversation/entities/notification.entity';
import { Reminder } from '../conversation/entities/reminder.entity';
import { AssistantLink, MissedCall } from '../customer-care/entities/customer-care.entity';
import { GrowthGreetingLog } from '../growth/entities/growth.entity';
import { ConversationMapping } from '../integration/entities/conversation-mapping.entity';
import { LibraryAutomation, LibraryRun } from '../library/entities/library.entity';
import { MessageCharge } from '../message-costs/entities/message-charge.entity';
import { BatchStatus, MessageBatch } from '../message/entities/message-batch.entity';
import { Message, MessageDirection } from '../message/entities/message.entity';
import { SalesActivity, SalesConversation, SalesProspect } from '../sales-agent/entities/sales-agent.entity';
import { ScrapeProfile, ScrapeProfileKey } from '../scraper/entities/scrape-profile.entity';
import { emptyProfile, ProfileData, searchText } from '../scraper/scraper-profile-data';
import { Session } from '../session/entities/session.entity';
import {
  SocialAccount,
  SocialCommentLog,
  SocialDmThread,
  SocialMessage,
} from '../social-automation/entities/social-automation.entity';
import { SimCall } from '../sim-phone/entities/sim-call.entity';
import { SimMessage } from '../sim-phone/entities/sim-message.entity';
import { StatusUpdate } from '../status-store/entities/status-update.entity';
import { AdReferral } from '../wa-business/entities/ad-referral.entity';
import { Invoice } from '../wa-business/entities/invoice.entity';
import { WaCall } from '../wa-business/entities/wa-call.entity';
import { WhatsAppFormSubmission } from '../whatsapp-form/entities/whatsapp-form-submission.entity';
import { WhatsAppEvent } from '../whatsapp-logs/entities/whatsapp-event.entity';
import { Lead } from '../workflow/entities/lead.entity';
import { WorkflowRun } from '../workflow/entities/workflow-run.entity';
import { PersonErasureService } from './person-erasure.service';
import { PrivacyController } from './privacy.controller';

jest.setTimeout(60_000); // a busy machine; a test normally takes milliseconds

/** Stands in for the API key guard: the x-biz header is the key's business, none means the platform admin. */
const asKey: CanActivate = {
  canActivate: (ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string>; apiKey?: unknown }>();
    req.apiKey = { id: 'key', businessId: req.headers['x-biz'] ?? null };
    return true;
  },
};

interface Who {
  phone: string;
  lid: string;
  name: string;
  ig: string;
}
const RAVI: Who = { phone: '919876543210', lid: '551234567890123', name: 'Ravi Kumar', ig: '17841400000000001' };
const MEERA: Who = { phone: '919800000000', lid: '559999999999999', name: 'Meera Shah', ig: '17841400000000002' };

describe('erasing a person (COMP-04, real SQLite)', () => {
  let ds: DataSource;
  let app: INestApplication<App>;
  const deleteFile = jest.fn().mockResolvedValue(undefined);

  const add = <T extends ObjectLiteral>(entity: EntityTarget<T>, row: object) =>
    ds.getRepository(entity).save(row as never) as unknown as Promise<T>;

  beforeEach(async () => {
    deleteFile.mockClear();
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [join(__dirname, '..', '..', '**', '*.entity.ts')],
      synchronize: true,
    }).initialize();
    const mod = await Test.createTestingModule({
      controllers: [PrivacyController],
      providers: [
        PersonErasureService,
        { provide: getDataSourceToken('data'), useValue: ds },
        // Given a transaction, eraseCalls needs nothing else of the service.
        { provide: AiCallingService, useValue: new (AiCallingService as unknown as new () => AiCallingService)() },
        { provide: StorageService, useValue: { deleteFile } },
      ],
    }).compile();
    app = mod.createNestApplication();
    app.useGlobalGuards(asKey);
    applyGlobalValidation(app);
    await app.init();
  });
  afterEach(async () => {
    await app.close();
    await ds.destroy();
  });

  const erase = async (body: object, biz = 'biz') => {
    const req = request(app.getHttpServer()).post('/api/privacy/erase-person');
    const res = await (biz ? req.set('x-biz', biz) : req).send(body);
    return { status: res.status, body: res.body as Record<string, any> };
  };

  /** A profile built from links, with the one link it is found again by. */
  const profile = async (businessId: string, name: string, over: Partial<ProfileData>) => {
    const data = { ...emptyProfile(), ...over };
    const { id } = await add(ScrapeProfile, { businessId, name, data, search: searchText(name, data) });
    await add(ScrapeProfileKey, { businessId, linkKey: `site:${id}`, profileId: id });
    return id;
  };
  /** A person as a company's website lists them. */
  const listed = ({ phone, name }: Who) => ({
    name,
    phones: [`+${phone.slice(0, 2)} ${phone.slice(2, 7)} ${phone.slice(7)}`],
    emails: [],
    details: 'Role: Advisor',
    from: 'https://company.example.in/team',
  });

  /** One business with one WhatsApp number and one Instagram account. */
  const business = async (businessId: string) => {
    const session = (await add(Session, { name: `number of ${businessId}`, businessId })).id;
    const account = await add(SocialAccount, {
      businessId,
      platform: 'instagram',
      accountName: 'Shop',
      accountId: `page-${businessId}`,
      accessToken: 'T',
      metadata: '{}',
    });
    const campaign = await add(Campaign, { businessId, name: 'Diwali', sessionId: session });
    return { businessId, session, account: account.id, campaign: campaign.id };
  };
  type Biz = Awaited<ReturnType<typeof business>>;

  /** A row about this person in every table that can hold one. */
  const fill = async ({ businessId, session, account, campaign }: Biz, who: Who) => {
    const { phone, name, ig } = who;
    const chatId = `${phone}@c.us`;
    const sessionId = session;
    const key = `${businessId}-${who === RAVI ? 1 : 2}`;
    const said = `words of ${name}`;
    const contact = await add(Contact, { businessId, waContactId: chatId, phone: `+${phone}`, name, email: key });
    const lead = {
      businessId,
      sessionId,
      chatId,
      customerPhone: phone,
      customerName: name,
      mainService: 'general',
      selectedService: 'x',
      pincode: '',
      firstMessage: said,
    };
    const { id: leadId } = await add(Lead, { ...lead, leadNumber: `LD-${key}` });
    await add(Lead, { ...lead, leadNumber: `IG-${key}`, sessionId: account, chatId: `ig:${ig}` });
    await add(Contact, { businessId, waContactId: `ig:${ig}`, name });
    const chat = await add(Conversation, { businessId, sessionId, chatId, chatName: name, lastMessagePreview: said });
    for (const [n, id] of [chatId, `${who.lid}@lid`].entries()) {
      const waMessageId = `${key}-${n}`;
      await add(Message, { sessionId, chatId: id, from: id, to: 'me', body: said, waMessageId });
      await add(BaileysStoredMessage, { sessionId, waMessageId, serializedMessage: said });
    }
    await add(Message, { sessionId, chatId: '120363@g.us', from: '120363@g.us', author: chatId, to: 'me', body: said });
    await add(SocialMessage, {
      businessId,
      accountId: account,
      platform: 'instagram',
      threadId: ig,
      customerName: name,
      direction: 'in',
      text: said,
    });
    await add(SocialDmThread, { businessId, accountId: account, threadId: ig, leadName: name, leadPhone: phone });
    await add(SocialCommentLog, {
      businessId,
      platform: 'instagram',
      postId: 'p',
      commentId: key,
      fromUserId: ig,
      fromUserName: name,
      commentText: said,
    });
    const deal = await add(Deal, {
      businessId,
      title: `${name.split(' ')[0]} policy`,
      contactName: name,
      contactPhone: `+91 ${phone.slice(2, 7)} ${phone.slice(7)}`,
      amount: 5000,
      stage: DealStage.WON,
      company: 'Asha & Sons',
      notes: said,
      contactId: contact.id,
      conversationId: chat.id,
    });
    await ds.getRepository(Deal).update(deal.id, { updatedAt: new Date('2026-01-02T00:00:00.000Z') });
    const dueAt = new Date();
    const reminder = await add(Reminder, { businessId, title: `Call ${name}`, dueAt, dealId: deal.id });
    await add(Reminder, { businessId, title: `Ask ${name}`, dueAt, conversationId: chat.id });
    await add(Notification, { businessId, type: 'x', title: `Call ${name}`, data: { reminderId: reminder.id } });
    await add(Notification, { businessId, type: 'x', title: `Missed WhatsApp call from +${phone}` });
    const on = { businessId, sessionId, chatId };
    await add(FollowupAttempt, { ...on, ruleId: 'r', conversationId: chat.id, sentAt: dueAt });
    await add(FollowupRule, { businessId, name: 'r', trigger: 'x', message: 'm', conditions: { chatIds: [chatId] } });
    await add(Feedback, { ...on, conversationId: chat.id, customerName: name, comment: said });
    const prospect = await add(SalesProspect, { businessId, phone, name, notes: said, status: 'contacted' });
    await add(SalesConversation, {
      businessId,
      prospectId: prospect.id,
      channel: 'whatsapp',
      thread: [{ from: 'prospect', text: said, at: '' }],
    });
    await add(CampaignRecipient, { campaignId: campaign, chatId, contactName: name });
    await add(ScheduledMessage, { ...on, content: `Dear ${name}`, scheduledAt: dueAt });
    await add(WorkflowRun, { ...on, workflowId: 'w', workflowVersion: 1, triggerData: { messageBody: said } });
    await add(AiCall, {
      businessId,
      agentId: 'a',
      phone: `+${phone}`,
      contactName: name,
      status: AiCallStatus.COMPLETED,
      transcript: [{ role: 'customer', text: said, at: '' }],
      durationSeconds: 60,
    });
    await add(MissedCall, { businessId, phone: `+${phone}`, name });
    await add(AssistantLink, { ...on, token: key, phone: `+${phone}`, transcript: [{ content: said }] });
    await add(GrowthGreetingLog, { businessId, chatId, name, kind: 'birthday', periodKey: '2026' });
    await add(WhatsAppFormSubmission, { ...on, formId: 'f', messageId: key, flowToken: 't', answers: { said } });
    await add(WhatsAppEvent, { sessionId, phone, kind: 'message.incoming', summary: said });
    await add(AdReferral, { sessionId, phone, messageId: key, customerName: name, sourceType: 'ad' });
    await add(WaCall, { sessionId, callId: key, phone, direction: 'in', status: 'missed' });
    const pluginId = key;
    await add(ConversationMapping, { sessionId, chatId, pluginId, instanceId: 'i', providerConversationId: key });
    await add(StatusUpdate, {
      sessionId,
      contactJid: chatId,
      contactName: name,
      waStatusId: key,
      type: 'image',
      mediaPath: `status/${key}.jpg`,
      postedAt: 1,
      expiresAt: 2,
    });
    await add(MessageCharge, { sessionId, waMessageId: key, chatId, estimatedInr: 0.8 });
    await add(ShopifyCheckout, { businessId, token: key, phone, firstName: name, checkoutUrl: 'u', totalPrice: 900 });
    await add(LibraryRun, { businessId, sessionId, itemTitle: 'post', failedChatIds: [chatId] });
    await add(Invoice, {
      businessId,
      sessionId,
      number: key,
      sellerName: 'Shop',
      customerName: name,
      phone,
      items: [],
      totalPaise: 100,
    });
    await add(ContactConsent, { businessId, waContactId: chatId, status: ConsentStatus.OPTED_IN, source: said });
    // Their own profile, with the number as a website writes it, and a company whose site lists them.
    await profile(businessId, name, {
      phones: [{ value: `0${phone.slice(2, 7)} ${phone.slice(7)}`, from: 'https://own.example.in' }],
    });
    await profile(businessId, `Company of ${key}`, { people: [listed(who)] });
    return { contactId: contact.id, leadId, dealId: deal.id, chatId };
  };

  /** Every row of every table, as text, by table. */
  const dump = async () => {
    const out = new Map<string, string[]>();
    for (const { tableName } of ds.entityMetadatas) {
      const rows: object[] = await ds.query(`SELECT * FROM "${tableName}"`);
      out.set(
        tableName,
        rows.map(r => JSON.stringify(r)),
      );
    }
    return out;
  };
  const tablesWith = (tables: Map<string, string[]>, ...marks: string[]) =>
    [...tables].filter(([, rows]) => rows.some(r => marks.some(x => r.includes(x)))).map(([name]) => name);

  it.each(['contactId', 'leadId'] as const)(
    'leaves no trace of them, found by %s, and touches nobody else',
    async by => {
      for (const who of [RAVI, MEERA]) await add(LidMapping, { lid: who.lid, phone: who.phone });
      const [mine, theirs] = [await business('biz'), await business('other')];
      const meera = await fill(mine, MEERA);
      await fill(theirs, RAVI);
      const before = await dump();
      const target = await fill(mine, RAVI);

      expect((await erase({ [by]: target[by] }, 'other')).status).toBe(404);
      const { status, body } = await erase({ [by]: target[by] });

      expect(status).toBe(200);
      expect(body).toEqual({
        optOutKept: false,
        erased: {
          contacts: 2,
          leads: 2,
          conversations: 1,
          messages: 3,
          socialMessages: 1,
          reminders: 2,
          followups: 1,
          salesProspects: 1,
          campaignRecipients: 1,
          scheduledMessages: 1,
          workflowRuns: 1,
          calls: 1,
          deals: 1,
          chatArchives: 0,
          other: expect.any(Number) as number,
        },
      });
      const after = await dump();
      // Every row that was there before they were added is still the same: the stranger's and the other business's.
      for (const [table, rows] of before) expect(after.get(table)).toEqual(expect.arrayContaining(rows));
      // Of the rest, only the invoice names them.
      const rest = new Map(
        [...after].map(([table, rows]) => [table, rows.filter(r => !before.get(table)!.includes(r))]),
      );
      expect(tablesWith(rest, RAVI.phone, RAVI.name, RAVI.lid, RAVI.ig, 'words of')).toEqual(['wa_invoices']);

      expect(await ds.getRepository(Deal).findOneByOrFail({ id: target.dealId })).toMatchObject({
        title: 'Deal',
        company: null,
        contactName: 'Erased person',
        contactPhone: '',
        contactId: null,
        conversationId: null,
        notes: null,
        amount: 5000,
        stage: DealStage.WON,
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      });
      expect((await ds.getRepository(Deal).findOneByOrFail({ id: meera.dealId })).title).toBe('Meera policy');
      expect(await ds.getRepository(MessageCharge).sum('estimatedInr')).toBeCloseTo(2.4);
      expect(deleteFile.mock.calls).toEqual([['status/biz-1.jpg']]);
    },
  );

  it('keeps a "stop" wherever it was given, so a later chat with them starts with it', async () => {
    const mine = await business('biz');
    await add(LidMapping, { lid: RAVI.lid, phone: RAVI.phone });
    const { contactId, chatId } = await fill(mine, RAVI);
    await ds.getRepository(Conversation).update({ chatId }, { tags: ['dnd'] });
    await ds.getRepository(SocialDmThread).update({ threadId: RAVI.ig }, { mode: 'stopped', reason: 'stop' });
    await ds.getRepository(SalesProspect).update({ phone: RAVI.phone }, { status: 'opted_out' });

    expect((await erase({ contactId })).body.optOutKept).toBe(true);

    const consents = await ds.getRepository(ContactConsent).find({ order: { waContactId: 'DESC' } });
    expect(consents.map(c => [c.waContactId, c.status, c.source])).toEqual([
      [chatId.slice(2), ConsentStatus.OPTED_OUT, null], // as campaigns save a number pasted without its 91
      [chatId, ConsentStatus.OPTED_OUT, null],
      [`${RAVI.lid}@lid`, ConsentStatus.OPTED_OUT, null],
    ]);
    expect(await ds.getRepository(SocialDmThread).find()).toEqual([
      expect.objectContaining({ mode: 'stopped', leadName: null, leadPhone: null, reason: null }),
    ]);
    expect((await ds.getRepository(SalesActivity).find()).map(a => a.type)).toEqual(['do_not_contact']);

    const none = {} as never;
    const conversations = new ConversationService(
      ds.getRepository(Conversation),
      ds.getRepository(Contact),
      none,
      none,
      none,
    );
    for (const id of [chatId, `${RAVI.lid}@lid`]) {
      expect((await conversations.getOrCreateConversation('biz', mine.session, id)).tags).toEqual(['dnd']);
    }
    expect((await conversations.getOrCreateConversation('biz', mine.session, `${MEERA.phone}@c.us`)).tags).toBeFalsy();
  });

  it('keeps "do not call me" said on an AI call, and an opt-out that was already a consent', async () => {
    const mine = await business('biz');
    const ravi = await fill(mine, RAVI);
    const meera = await fill(mine, MEERA);
    await ds
      .getRepository(AiCall)
      .update({ phone: `+${RAVI.phone}` }, { channel: 'phone', outcome: AiCallOutcome.DO_NOT_CALL });
    await ds.getRepository(ContactConsent).update({ waContactId: meera.chatId }, { status: ConsentStatus.OPTED_OUT });
    await erase({ leadId: ravi.leadId });
    await erase({ leadId: meera.leadId });
    expect((await ds.getRepository(ContactConsent).find()).map(c => `${c.waContactId} ${c.status}`).sort()).toEqual(
      [meera.chatId, ravi.chatId]
        .flatMap(id => [id, id.slice(2)])
        .map(id => `${id} opted_out`)
        .sort(),
    );
  });

  it('matches the whole number however it was written, never a part of it or an empty one', async () => {
    const mine = await business('biz');
    const deal = (contactPhone: string) =>
      add(Deal, { businessId: 'biz', title: 'Order', contactName: 'A', contactPhone });
    const lead = (chatId: string, customerPhone: string) =>
      add(Lead, {
        leadNumber: `LD-${chatId}-${customerPhone}`,
        businessId: 'biz',
        sessionId: mine.session,
        chatId,
        customerPhone,
        mainService: 'general',
        selectedService: 'x',
        pincode: '',
      });
    for (const phone of ['98765 43210', '+91-9876543210', '919876543210']) await deal(phone);
    const others = [await deal('9876543'), await deal('19198765432101'), await deal(''), await deal('n/a')];
    const { id: contactId } = await add(Contact, { businessId: 'biz', waContactId: '9876543210', name: 'Ravi' });
    const blank = await lead('999@lid', '');
    // Somebody else typed Ravi's number: their own contact stays, without that number.
    const typist = await add(Contact, { businessId: 'biz', waContactId: `${MEERA.phone}@c.us`, phone: RAVI.phone });
    await add(Message, { sessionId: mine.session, chatId: `${MEERA.phone}@c.us`, from: 'x', to: 'y', body: 'hi' });

    expect((await erase({ contactId })).body.erased).toMatchObject({ contacts: 1, leads: 0, deals: 3, messages: 0 });
    const kept = await ds.getRepository(Deal).findBy({ contactName: 'A' });
    expect(kept.map(d => d.id).sort()).toEqual(others.map(d => d.id).sort());
    expect((await ds.getRepository(Contact).findOneByOrFail({ id: typist.id })).phone).toBeNull();

    // A person without a known number: only their own chat, not every row with an empty phone.
    await lead('888@lid', '');
    expect((await erase({ leadId: blank.id })).body.erased).toMatchObject({ leads: 1, deals: 0 });
    expect(await ds.getRepository(Lead).count()).toBe(1);
  });

  const leadOf = (sessionId: string, chatId: string, customerPhone: string, over: object = {}) =>
    add(Lead, {
      leadNumber: `LD-${chatId}-${customerPhone}`,
      businessId: 'biz',
      sessionId,
      chatId,
      customerPhone,
      mainService: 'general',
      selectedService: 'x',
      pincode: '',
      ...over,
    });

  it('refuses a WhatsApp number of the business itself, and never deletes what a number sent to others', async () => {
    const { session } = await business('biz');
    const staff = `${RAVI.phone}@c.us`;
    const own = await add(Session, { name: 'B', businessId: 'biz', phone: RAVI.phone });
    const to = (chatId: string, direction: MessageDirection) =>
      add(Message, { sessionId: own.id, chatId, from: staff, to: chatId, body: 'hi', direction });
    await to(`${MEERA.phone}@c.us`, MessageDirection.OUTGOING);
    await add(Message, { sessionId: session, chatId: staff, from: staff, to: 'me', body: 'test' });
    const { id: leadId } = await leadOf(session, staff, RAVI.phone);

    const refused = await erase({ leadId });
    expect([refused.status, refused.body.message]).toEqual([400, expect.stringContaining('your own WhatsApp numbers')]);
    expect(await ds.getRepository(Message).count()).toBe(2);

    // Logged out since: the number is no longer known as theirs, the rows it sent still are.
    await ds.getRepository(Session).update(own.id, { phone: null });
    expect((await erase({ leadId })).body.erased).toMatchObject({ leads: 1, messages: 1 });
    expect((await ds.getRepository(Message).find()).map(m => m.chatId)).toEqual([`${MEERA.phone}@c.us`]);
  });

  it('keeps the lead of somebody else who typed this number, with their own number on it', async () => {
    const { session } = await business('biz');
    await add(LidMapping, { lid: MEERA.lid, phone: MEERA.phone });
    const typed = [
      await leadOf(session, `${MEERA.phone}@c.us`, RAVI.phone, { customerName: 'Meera' }),
      await leadOf(session, `${MEERA.lid}@lid`, RAVI.phone, { customerName: 'Meera' }),
    ];
    const call = await add(AiCall, { businessId: 'biz', agentId: 'a', phone: MEERA.phone, leadId: typed[0].id });
    const { id: leadId } = await leadOf(session, `${RAVI.phone}@c.us`, RAVI.phone);
    const hidden = await leadOf(session, 'ig:123', RAVI.phone);

    expect((await erase({ leadId })).body.erased).toMatchObject({ leads: 2, calls: 0 });
    const left = await ds.getRepository(Lead).find();
    expect(left.map(l => l.id).sort()).toEqual(typed.map(l => l.id).sort());
    expect(left.map(l => l.customerPhone)).toEqual([MEERA.phone, MEERA.phone]);
    expect(left.map(l => l.id)).not.toContain(hidden.id);
    expect(await ds.getRepository(AiCall).existsBy({ id: call.id })).toBe(true);
  });

  describe('a number saved without its country code', () => {
    const LOCAL = `${RAVI.phone.slice(2)}@c.us`;
    const saved = async (campaign: string) => {
      await add(CampaignRecipient, { campaignId: campaign, chatId: LOCAL, contactName: 'Ravi' });
      return add(Contact, { businessId: 'biz', waContactId: LOCAL, phone: RAVI.phone.slice(2), name: 'Ravi' });
    };

    it.each(['lead', 'contact'])('is the same person, starting from the %s', async from => {
      const { session, campaign } = await business('biz');
      const contact = await saved(campaign);
      const lead = await leadOf(session, `${RAVI.phone}@c.us`, RAVI.phone);
      const { body } = await erase(from === 'lead' ? { leadId: lead.id } : { contactId: contact.id });
      expect(body.erased).toMatchObject({ contacts: 1, leads: 1, campaignRecipients: 1 });
    });

    it('is somebody abroad once they wrote from exactly that number', async () => {
      const { session, campaign } = await business('biz');
      const contact = await saved(campaign);
      const direction = MessageDirection.INCOMING;
      await add(Message, { sessionId: session, chatId: LOCAL, from: LOCAL, to: 'me', body: 'hi', direction });
      const lead = await leadOf(session, `${RAVI.phone}@c.us`, RAVI.phone);
      expect((await erase({ leadId: lead.id })).body.erased).toMatchObject({ campaignRecipients: 0, messages: 0 });
      await leadOf(session, `${RAVI.phone}@c.us`, RAVI.phone);
      expect((await erase({ contactId: contact.id })).body.erased).toMatchObject({ leads: 0, messages: 1 });
    });
  });

  it.each([
    ['Om', 'Om term plan', 'Deal'],
    ['જય', 'જય car', 'Deal'],
    ['Om', 'Home loan', 'Home loan'],
    ['Om Shah', 'Om term plan', 'Om term plan'],
  ])('a deal with %s titled "%s" becomes "%s"', async (name, title, expected) => {
    const contact = await add(Contact, { businessId: 'biz', waContactId: `${RAVI.phone}@c.us`, name });
    await add(Deal, { businessId: 'biz', title, contactName: 'x', contactPhone: '', contactId: contact.id });
    await erase({ contactId: contact.id });
    expect((await ds.getRepository(Deal).find()).map(d => d.title)).toEqual([expected]);
  });

  it('takes them out of posts, segments and finished bulk sends', async () => {
    const mine = await business('biz');
    const { contactId, chatId } = await fill(mine, RAVI);
    const other = `${MEERA.phone}@c.us`;
    const post = { businessId: 'biz', name: 'p', sessionId: mine.session, itemIds: ['i'], schedule: {} };
    const shared = await add(LibraryAutomation, { ...post, chatIds: [chatId, other] });
    const only = await add(LibraryAutomation, { ...post, chatIds: [chatId] });
    const segment = await add(ContactSegment, {
      businessId: 'biz',
      name: 's',
      type: 'static',
      staticContactIds: [contactId, 'c2'],
      contactCount: 2,
    });
    const text = (id: string) => ({ chatId: id, type: 'text', content: { text: 'Dear' }, variables: { name: 'Ravi' } });
    const batch = await add(MessageBatch, {
      sessionId: mine.session,
      batchId: 'b',
      status: BatchStatus.CANCELLED,
      messages: [text(chatId), text(other), text(chatId)],
      results: [{ chatId, status: 'sent' }],
      currentIndex: 1,
      progress: { total: 3, sent: 1, failed: 0, pending: 2, cancelled: 0 },
    });

    expect((await erase({ contactId })).status).toBe(200);

    const automations = ds.getRepository(LibraryAutomation);
    expect(await automations.findOneBy({ id: shared.id })).toMatchObject({ chatIds: [other], enabled: true });
    expect(await automations.findOneBy({ id: only.id })).toMatchObject({ chatIds: [], enabled: false });
    expect(await ds.getRepository(ContactSegment).findOneBy({ id: segment.id })).toMatchObject({
      staticContactIds: ['c2'],
      contactCount: 1,
    });
    expect(await ds.getRepository(MessageBatch).findOneBy({ id: batch.id })).toMatchObject({
      messages: [{ chatId: '', type: 'text', content: {} }, text(other)],
      results: [{ chatId: '', status: 'sent' }],
      progress: { total: 2, sent: 1, pending: 1 },
    });
  });

  it.each([
    [
      'an AI call with them is going on',
      () => ds.getRepository(AiCall).update({ businessId: 'biz' }, { status: AiCallStatus.IN_PROGRESS }),
      'End this call first',
    ],
    [
      'a bulk send to them is running',
      async () => {
        const [{ id: sessionId }] = await ds.getRepository(Session).find();
        const messages = [{ chatId: `${RAVI.phone}@c.us`, type: 'text', content: {} }];
        await add(MessageBatch, { sessionId, batchId: 'b', status: BatchStatus.PROCESSING, messages });
      },
      'bulk send to this person is still running',
    ],
  ])('erases nothing while %s', async (_label, arrange, message) => {
    const { contactId } = await fill(await business('biz'), RAVI);
    await arrange();
    const before = await dump();
    const { status, body } = await erase({ contactId });
    expect([status, body.message]).toEqual([400, expect.stringContaining(message)]);
    expect(await dump()).toEqual(before);
  });

  it('refuses a group and a request that does not name exactly one person', async () => {
    const group = await add(Contact, { businessId: 'biz', waContactId: '120363@g.us' });
    expect((await erase({ contactId: group.id })).status).toBe(400);
    expect((await erase({})).status).toBe(400);
    expect((await erase({ contactId: group.id, leadId: group.id })).status).toBe(400);
    expect((await erase({ contactId: 'x' })).status).toBe(400);
  });

  it('for the platform admin works in the business of the row, with the old rows of the default business', async () => {
    const { id: main } = await add(Business, { name: 'Default', slug: 'default' });
    const theirs = await business('other');
    await fill(theirs, RAVI);
    const { contactId } = await fill(await business(main), RAVI);
    const free = await add(Session, { name: 'free', businessId: null });
    await add(Conversation, { businessId: 'default', sessionId: free.id, chatId: `${RAVI.phone}@c.us` });
    await add(Message, { sessionId: free.id, chatId: `${RAVI.phone}@c.us`, from: 'x', to: 'y', body: 'old' });

    const { body } = await erase({ contactId }, '');
    // The lid message stays: nothing here says that privacy id is this person.
    expect(body.erased).toMatchObject({ conversations: 2, messages: 3 });
    expect(await ds.getRepository(Message).countBy({ sessionId: theirs.session })).toBe(3);
  });

  it('is for admins of the business, not for a key limited to some numbers', () => {
    const handler = Object.getOwnPropertyDescriptor(PrivacyController.prototype, 'erasePerson')!.value as object;
    expect(Reflect.getMetadata(REQUIRED_ROLE_KEY, handler)).toBe(ApiKeyRole.ADMIN);
    expect(Reflect.getMetadata(OWN_BUSINESS_KEY, handler)).toBe(true);
    expect(Reflect.getMetadata(UNSCOPED_KEY, handler)).toBe(true);
  });

  it('deletes imported chat archives matching the person phone, leaving other numbers and businesses', async () => {
    const mine = await business('biz');
    const { contactId } = await fill(mine, RAVI);

    const addArchive = async (businessId: string, chatName: string, phone: string | null) => {
      const a = await add(ChatArchive, {
        businessId,
        chatName,
        phone,
        myName: null,
        fileName: `${chatName}.txt`,
        messageCount: 1,
        firstAt: new Date(),
        lastAt: new Date(),
        authors: [chatName],
      });
      await add(ChatArchiveMessage, {
        archiveId: a.id,
        businessId,
        seq: 1,
        sentAt: new Date(),
        author: chatName,
        body: 'hi',
        mediaName: null,
        isSystem: false,
      });
      return a.id;
    };

    const targetId = await addArchive('biz', RAVI.name, RAVI.phone);
    const otherPhoneId = await addArchive('biz', MEERA.name, MEERA.phone);
    const noPhoneId = await addArchive('biz', RAVI.name, null);
    const otherBizId = await addArchive('other', RAVI.name, RAVI.phone);

    const { status, body } = await erase({ contactId });
    expect(status).toBe(200);
    expect(body.erased).toMatchObject({ chatArchives: 1 });

    const leftArchives = await ds.getRepository(ChatArchive).find();
    expect(leftArchives.map(a => a.id).sort()).toEqual([otherPhoneId, noPhoneId, otherBizId].sort());
    expect(await ds.getRepository(ChatArchiveMessage).count({ where: { archiveId: targetId } })).toBe(0);
    expect(await ds.getRepository(ChatArchiveMessage).count()).toBe(3);
  });

  it('takes them out of the profiles built from links, and leaves a company that only lists them', async () => {
    const mine = await business('biz');
    const { contactId } = await fill(mine, RAVI);
    const profiles = ds.getRepository(ScrapeProfile);
    await profiles.clear();
    await ds.getRepository(ScrapeProfileKey).clear();
    const from = 'https://one.example.in';

    const gone = [
      await profile('biz', 'By the number', { phones: [{ value: `+${RAVI.phone}`, from }] }),
      // `fill` gives the contact this email.
      await profile('biz', 'By the email', { emails: [{ value: ' BIZ-1 ', from }] }),
      await profile('biz', 'By the WhatsApp link', {
        accounts: [{ platform: 'whatsapp', handle: RAVI.phone, url: `https://wa.me/${RAVI.phone}`, from }],
      }),
    ];
    const company = await profile('biz', 'Shah Insurance', {
      phones: [{ value: '079 2658 2301', from }],
      people: [listed(RAVI), listed(MEERA), { ...listed(MEERA), name: 'By email', phones: [], emails: ['biz-1'] }],
    });
    const stay = [
      company,
      // A longer number that holds the same digits is somebody else.
      await profile('biz', 'A longer number', { phones: [{ value: `+${RAVI.phone}9`, from }] }),
      await profile('biz', 'Somebody else', { phones: [{ value: `+${MEERA.phone}`, from }], people: [listed(MEERA)] }),
      await profile('other', 'Another business', { phones: [{ value: `+${RAVI.phone}`, from }] }),
    ];

    expect((await erase({ contactId })).status).toBe(200);

    expect((await profiles.find()).map(p => p.id).sort()).toEqual([...stay].sort());
    expect((await ds.getRepository(ScrapeProfileKey).find()).map(k => k.profileId).sort()).toEqual([...stay].sort());
    expect(await ds.getRepository(ScrapeProfileKey).countBy({ profileId: In(gone) })).toBe(0);
    const kept = await profiles.findOneByOrFail({ id: company });
    expect(kept.data.people).toEqual([listed(MEERA)]);
    expect(kept.data.phones).toEqual([{ value: '079 2658 2301', from }]);
    // It is no longer found by them.
    expect(kept.search).toBe(searchText('Shah Insurance', kept.data));
    expect(kept.search).not.toContain(RAVI.phone.slice(-10));
    expect(kept.search).not.toContain('ravi');
  });

  it('deletes SIM calls and SMS with the person, but not while they are on the line', async () => {
    const { contactId } = await fill(await business('biz'), RAVI);
    const rows = [
      { businessId: 'biz', number: `+${RAVI.phone}` },
      { businessId: 'biz', number: `+${MEERA.phone}` },
      { businessId: 'other', number: `+${RAVI.phone}` },
    ];
    const calls: SimCall[] = [];
    for (const row of rows) {
      const call = { ...row, phoneId: 'p', direction: 'in', status: 'active', startedAt: new Date() };
      calls.push(await add(SimCall, call));
      await add(SimMessage, { ...row, phoneId: 'p', body: 'hi', status: 'sent' });
    }
    expect((await erase({ contactId })).status).toBe(400);
    expect(await ds.getRepository(SimMessage).count()).toBe(3);

    await ds.getRepository(SimCall).update({ id: calls[0].id }, { status: 'ended' });
    expect((await erase({ contactId })).status).toBe(200);
    const left = rows
      .slice(1)
      .map(r => r.number)
      .sort();
    expect((await ds.getRepository(SimCall).find()).map(r => r.number).sort()).toEqual(left);
    expect((await ds.getRepository(SimMessage).find()).map(r => r.number).sort()).toEqual(left);
  });
});
