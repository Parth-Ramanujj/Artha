import { join } from 'path';
import { DataSource } from 'typeorm';
import { BaileysStoredMessage } from '../../engine/adapters/baileys-stored-message.entity';
import { LidMapping } from '../../engine/identity/lid-mapping.entity';
import { Business } from '../business/entities/business.entity';
import { Contact } from '../conversation/entities/contact.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { Message } from '../message/entities/message.entity';
import { SalesConversation, SalesProspect } from '../sales-agent/entities/sales-agent.entity';
import { Session } from '../session/entities/session.entity';
import { WhatsAppEvent } from '../whatsapp-logs/entities/whatsapp-event.entity';
import { Agent } from './entities/agent.entity';
import { Lead, LeadStatus } from './entities/lead.entity';
import { WorkflowRun } from './entities/workflow-run.entity';
import { LeadService } from './lead.service';

jest.setTimeout(30_000); // a busy machine; a test normally takes milliseconds

const PHONE = '919876543210';
const CHAT = `${PHONE}@c.us`;
const LID = '551234567890123@lid';
const STRANGER = '919800000000@c.us';

describe('deleting a lead deletes its stored WhatsApp chat (COMP-03)', () => {
  let ds: DataSource;
  let service: LeadService;
  let mine: string;
  let mine2: string;
  let theirs: string;

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [join(__dirname, '..', '..', '**', '*.entity.ts')],
      synchronize: true,
    }).initialize();
    service = new LeadService(ds.getRepository(Lead), ds.getRepository(Agent));
    const number = async (name: string, businessId: string | null) =>
      (await ds.getRepository(Session).save({ name, businessId })).id;
    [mine, mine2, theirs] = [await number('a', 'biz'), await number('b', 'biz'), await number('c', 'other')];
  });
  afterEach(() => ds.destroy());

  const say = (sessionId: string, chatId: string, body = 'hello') => {
    const waMessageId = `${sessionId}-${chatId}-${body}`;
    return Promise.all([
      ds.getRepository(Message).save({ sessionId, chatId, from: chatId, to: 'me', body, waMessageId }),
      ds.getRepository(BaileysStoredMessage).save({ sessionId, waMessageId, serializedMessage: body }),
    ]);
  };
  const lead = (chatId: string, customerPhone: string, over: Partial<Lead> = {}) =>
    ds.getRepository(Lead).save({
      leadNumber: `LD-${Math.random()}`,
      businessId: 'biz',
      sessionId: mine,
      chatId,
      customerPhone,
      mainService: 'general',
      selectedService: 'x',
      pincode: '',
      status: LeadStatus.NEW,
      ...over,
    });
  const left = async () => (await ds.getRepository(Message).find()).map(m => `${m.sessionId}|${m.chatId}`).sort();

  it('on every number of the business, under the phone and the privacy id, and nobody else’s', async () => {
    await ds.getRepository(LidMapping).save({ lid: '551234567890123', phone: PHONE });
    for (const [number, chat] of [
      [mine, CHAT],
      [mine2, CHAT],
      [mine, LID],
      [mine, STRANGER],
      [theirs, CHAT],
    ]) {
      await say(number, chat);
    }
    const run = { workflowId: 'w', workflowVersion: 1, chatId: CHAT, triggerData: { messageBody: 'hello' } };
    await ds.getRepository(WorkflowRun).save([
      { ...run, businessId: 'biz' },
      { ...run, businessId: 'other' },
      { ...run, businessId: 'biz', chatId: STRANGER },
    ]);
    const chat = { chatId: CHAT, lastMessagePreview: 'hello', unreadCount: 2, tags: ['dnd'] };
    await ds.getRepository(Conversation).save([
      { ...chat, businessId: 'biz', sessionId: mine },
      { ...chat, businessId: 'other', sessionId: theirs },
    ]);
    const event = { kind: 'message.incoming', phone: PHONE, summary: 'Incoming text: “hello”' };
    await ds.getRepository(WhatsAppEvent).save([
      { ...event, sessionId: mine },
      { ...event, sessionId: theirs },
    ]);
    await ds.getRepository(Contact).save({ businessId: 'biz', waContactId: CHAT });

    const { id } = await lead(CHAT, PHONE);
    await expect(service.deleteLead(id, 'other')).rejects.toThrow('Lead not found');
    expect(await left()).toHaveLength(5);
    await service.deleteLead(id, 'biz');

    expect(await left()).toEqual([`${mine}|${STRANGER}`, `${theirs}|${CHAT}`].sort());
    expect(await ds.getRepository(BaileysStoredMessage).count()).toBe(2);
    expect((await ds.getRepository(WorkflowRun).find()).map(r => `${r.businessId}|${r.chatId}`).sort()).toEqual([
      `biz|${STRANGER}`,
      `other|${CHAT}`,
    ]);
    // The chat itself stays with its opt-out, without their words.
    expect(await ds.getRepository(Conversation).findOneBy({ businessId: 'biz' })).toMatchObject({
      lastMessagePreview: null,
      unreadCount: 0,
      tags: ['dnd'],
    });
    expect((await ds.getRepository(Conversation).findOneByOrFail({ businessId: 'other' })).lastMessagePreview).toBe(
      'hello',
    );
    expect((await ds.getRepository(WhatsAppEvent).find()).map(e => e.sessionId)).toEqual([theirs]);
    expect(await ds.getRepository(Contact).count()).toBe(1);
  });

  it('from a privacy id also finds the chat under the phone', async () => {
    await say(mine, CHAT);
    await say(mine, LID);
    await service.deleteLead((await lead(LID, PHONE)).id, 'biz');
    expect(await left()).toEqual([]);
  });

  it('empties the same words on their other leads and in the sales agent chat, not its emails', async () => {
    const firstMessage = 'hello';
    const old = await lead(CHAT, PHONE, { firstMessage, status: LeadStatus.CONVERTED });
    const others = [
      await lead(STRANGER, '919800000000', { firstMessage }),
      await lead(CHAT, PHONE, { firstMessage, businessId: 'other' }),
    ];
    const chat = async (businessId: string, phone: string) => {
      const prospect = await ds.getRepository(SalesProspect).save({ businessId, phone });
      const said = { from: 'prospect' as const, text: 'hello', at: '' };
      const thread = [said, { ...said, channel: 'whatsapp' as const }, { ...said, channel: 'email' as const }];
      return ds
        .getRepository(SalesConversation)
        .save({ businessId, prospectId: prospect.id, channel: 'whatsapp', thread });
    };
    const mineChat = await chat('biz', PHONE);
    const kept = [await chat('biz', '919800000000'), await chat('other', PHONE)];

    await service.deleteLead((await lead(CHAT, PHONE)).id, 'biz');

    const first = async (id: string) => (await ds.getRepository(Lead).findOneByOrFail({ id })).firstMessage;
    expect(await first(old.id)).toBeNull();
    for (const l of others) expect(await first(l.id)).toBe('hello');
    const thread = async (id: string) => (await ds.getRepository(SalesConversation).findOneByOrFail({ id })).thread;
    expect((await thread(mineChat.id)).map(e => e.channel)).toEqual(['email']);
    for (const c of kept) expect(await thread(c.id)).toHaveLength(3);
  });

  it('empties the first message of the other leads of a social chat, and the message log of a privacy id', async () => {
    const old = await lead('ig:1', '', { firstMessage: 'hello', status: LeadStatus.LOST });
    await service.deleteLead((await lead('ig:1', '')).id, 'biz');
    expect((await ds.getRepository(Lead).findOneByOrFail({ id: old.id })).firstMessage).toBeNull();
    const event = { sessionId: mine, kind: 'message.incoming', phone: LID.split('@')[0], summary: 'hello' };
    await ds.getRepository(WhatsAppEvent).save(event);
    await service.deleteLead((await lead(LID, '')).id, 'biz');
    expect(await ds.getRepository(WhatsAppEvent).count()).toBe(0);
  });

  it('never touches the chat of another number that was typed in this chat', async () => {
    await say(mine, CHAT);
    await say(mine, STRANGER);
    await service.deleteLead((await lead(CHAT, '919800000000')).id, 'biz');
    expect(await left()).toEqual([`${mine}|${STRANGER}`]);
  });

  it('leaves a group chat, and other chats when the phone is empty', async () => {
    await say(mine, '120363@g.us');
    await say(mine, LID);
    await service.deleteLead((await lead('120363@g.us', '')).id, 'biz');
    await service.deleteLead((await lead('999@lid', '')).id, 'biz');
    expect(await left()).toEqual([`${mine}|120363@g.us`, `${mine}|${LID}`].sort());
  });

  it('covers a number without a business only for the default business', async () => {
    const { id: main } = await ds.getRepository(Business).save({ name: 'Default', slug: 'default' });
    const free = (await ds.getRepository(Session).save({ name: 'free', businessId: null })).id;
    await say(free, CHAT);
    await service.deleteLead((await lead(CHAT, PHONE)).id, 'biz');
    expect(await left()).toHaveLength(1);
    await service.deleteLead((await lead(CHAT, PHONE, { businessId: main })).id);
    expect(await left()).toEqual([]);
  });
});
