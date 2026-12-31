import { DataSource, Repository } from 'typeorm';
import { DealService } from './deal.service';
import { Deal, DealStage } from './entities/deal.entity';
import { Contact } from './entities/contact.entity';
import { Conversation, ConversationStatus } from './entities/conversation.entity';

describe('DealService links a deal to its WhatsApp chat (SQLite)', () => {
  let ds: DataSource;
  let dealRepo: Repository<Deal>;
  let contactRepo: Repository<Contact>;
  let convoRepo: Repository<Conversation>;
  let service: DealService;

  const addChat = (chatId: string, businessId = 'biz', lastMessageAt = new Date('2026-11-20T10:00:00Z')) =>
    convoRepo.save(
      convoRepo.create({ businessId, sessionId: 's', chatId, status: ConversationStatus.OPEN, lastMessageAt }),
    );

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Deal, Contact, Conversation],
      synchronize: true,
    });
    await ds.initialize();
    dealRepo = ds.getRepository(Deal);
    contactRepo = ds.getRepository(Contact);
    convoRepo = ds.getRepository(Conversation);
    service = new DealService(dealRepo, contactRepo, convoRepo, {} as never);
  });

  afterEach(async () => {
    await ds.destroy();
  });

  it('links the chat of the linked contact', async () => {
    const chat = await addChat('911111111111@c.us');
    const contact = await contactRepo.save(
      contactRepo.create({ businessId: 'biz', waContactId: '911111111111@c.us', name: 'Asha', phone: '911111111111' }),
    );

    const deal = await service.create('biz', { title: 'Order', contactId: contact.id });

    expect(deal.conversationId).toBe(chat.id);
  });

  it('links by phone, ignoring +, spaces and dashes', async () => {
    const chat = await addChat('919876543210@c.us');

    const deal = await service.create('biz', { title: 'Order', contactName: 'Ravi', contactPhone: '+91 98765-43210' });

    expect(deal.conversationId).toBe(chat.id);
  });

  it('never links a chat from another business, and leaves it null when no chat exists', async () => {
    await addChat('919876543210@c.us', 'other');

    const deal = await service.create('biz', { title: 'Order', contactName: 'Ravi', contactPhone: '919876543210' });

    expect(deal.conversationId).toBeNull();
  });

  it('links an older unlinked deal on its next update, and stamps the stage change', async () => {
    const deal = await service.create('biz', { title: 'Order', contactName: 'Ravi', contactPhone: '919876543210' });
    expect(deal.conversationId).toBeNull();
    const chat = await addChat('919876543210@c.us');

    const updated = await service.update(deal.id, 'biz', { stage: DealStage.PROPOSAL });

    expect(updated.conversationId).toBe(chat.id);
    expect(updated.stageChangedAt).not.toBeNull();
  });

  it('drops the old chat when a deal is edited to another person, and keeps it for a reformatted number', async () => {
    const first = await addChat('919876543210@c.us');
    const second = await addChat('912222222222@c.us');
    const deal = await service.create('biz', { title: 'Order', contactName: 'Ravi', contactPhone: '919876543210' });

    expect((await service.update(deal.id, 'biz', { contactPhone: '+91 98765 43210' })).conversationId).toBe(first.id);
    expect((await service.update(deal.id, 'biz', { contactPhone: '912222222222' })).conversationId).toBe(second.id);
    expect((await service.update(deal.id, 'biz', { contactPhone: '913333333333' })).conversationId).toBeNull();
  });

  it('drops the linked contact when only the phone is changed to another person', async () => {
    const asha = await addChat('911111111111@c.us');
    const own = await addChat('913333333333@c.us', 'biz', new Date('2026-01-01T10:00:00Z'));
    const contact = await contactRepo.save(
      contactRepo.create({ businessId: 'biz', waContactId: '911111111111@c.us', name: 'Asha', phone: '1111111111' }),
    );
    const { id } = await service.create('biz', { title: 'Order', contactId: contact.id });

    const same = await service.update(id, 'biz', { contactPhone: '+91 11111 11111' });
    expect(same).toMatchObject({ contactId: contact.id, conversationId: asha.id });
    const noChat = await service.update(id, 'biz', { contactPhone: '922222222222', contactId: contact.id });
    expect(noChat).toMatchObject({ contactId: null, conversationId: null });

    await service.update(id, 'biz', { contactPhone: '911111111111', contactId: contact.id });
    const ownChat = await service.update(id, 'biz', { contactPhone: '913333333333' });
    expect(ownChat).toMatchObject({ contactId: null, conversationId: own.id });
  });

  it('lists the chat of a customer who first wrote after the deal was made, with two lookups for all deals', async () => {
    const contact = await contactRepo.save(contactRepo.create({ businessId: 'biz', waContactId: '77@lid', name: 'A' }));
    await service.create('biz', { title: 'phone', contactName: 'Ravi', contactPhone: '+91 98765-43210' });
    await service.create('biz', { title: 'contact', contactId: contact.id, contactPhone: '912222222222' });
    await service.create('biz', { title: 'none', contactName: 'Z', contactPhone: '914444444444' });
    const byPhone = await addChat('919876543210@c.us');
    await addChat('912222222222@c.us', 'biz', new Date('2026-01-01T10:00:00Z'));
    const byContact = await addChat('77@lid');
    await addChat('914444444444@c.us', 'other');
    const lookups = [jest.spyOn(contactRepo, 'find'), jest.spyOn(convoRepo, 'find')];

    const chats = Object.fromEntries((await service.findAll('biz')).map(d => [d.title, d.conversationId]));

    expect(chats).toEqual({ phone: byPhone.id, contact: byContact.id, none: null });
    expect(lookups.map(l => l.mock.calls.length)).toEqual([1, 1]);
  });

  it('keeps an explicitly given conversation', async () => {
    await addChat('919876543210@c.us');
    const other = await addChat('912222222222@c.us');

    const deal = await service.create('biz', {
      title: 'Order',
      contactName: 'Ravi',
      contactPhone: '919876543210',
      conversationId: other.id,
    });

    expect(deal.conversationId).toBe(other.id);
  });
});
