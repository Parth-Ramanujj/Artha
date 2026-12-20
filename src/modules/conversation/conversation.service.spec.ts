import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { DataSource } from 'typeorm';
import { ImportContactsDto } from './dto/conversation.dto';
import { Conversation, ConversationStatus } from './entities/conversation.entity';
import { Contact } from './entities/contact.entity';
import { Deal } from './entities/deal.entity';
import { ContactConsent } from '../campaign/entities/contact-consent.entity';
import { ConversationService, isHeldForPerson } from './conversation.service';

describe('ConversationService (real queries)', () => {
  let ds: DataSource;
  let service: ConversationService;
  let a1: Conversation;
  let a2: Conversation;
  const askRating = jest.fn().mockResolvedValue(undefined);

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Conversation, Contact, ContactConsent, Deal],
      synchronize: true,
    });
    await ds.initialize();
    service = new ConversationService(
      ds.getRepository(Conversation),
      ds.getRepository(Contact),
      { getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'owner' }) } as never,
      { alertConversationAssigned: () => Promise.resolve() } as never,
      { requestFeedbackViaWhatsApp: askRating } as never,
    );
    const add = (businessId: string, sessionId: string, chatId: string, extra: Partial<Conversation> = {}) =>
      ds.getRepository(Conversation).save({ businessId, sessionId, chatId, lastMessageAt: new Date(1), ...extra });
    a1 = await add('A', 'num-1', '911@c.us', { chatName: 'Ravi Shah', unreadCount: 3 });
    a2 = await add('A', 'num-2', '912@c.us', { chatName: '=cmd()', unreadCount: 2, status: ConversationStatus.CLOSED });
    await add('B', 'num-3', '913@c.us', { unreadCount: 9 });
  });
  afterEach(() => ds.destroy());

  const ids = async (opts: Parameters<ConversationService['findAllConversations']>[1]) =>
    (await service.findAllConversations('A', opts)).map(c => c.chatId).sort();

  it('keeps a key limited to one number out of the other numbers’ chats', async () => {
    const numbers = ['num-1'];
    expect(await ids({})).toEqual(['911@c.us', '912@c.us']);
    expect(await ids({ numbers })).toEqual(['911@c.us']);
    expect(await ids({ numbers, sessionId: 'num-2' })).toEqual([]);
    expect(await service.exportConversationsCsv('A', numbers)).not.toContain('912@c.us');

    await expect(service.findOneConversation(a2.id, 'A', numbers)).rejects.toThrow('Not authorized');
    await expect(service.resetUnread(a2.id, 'A', numbers)).rejects.toThrow('Not authorized');
    await expect(service.updateConversation(a2.id, 'A', { status: ConversationStatus.OPEN }, numbers)).rejects.toThrow(
      'Not authorized',
    );
    await expect(service.findOneConversation(a1.id, 'A', numbers)).resolves.toMatchObject({ id: a1.id });
    // Automations pass no limit.
    await expect(service.findOneConversation(a2.id, 'A')).resolves.toMatchObject({ id: a2.id });
  });

  it('deleting a contact unlinks its deals instead of leaving a dead link', async () => {
    const contact = await service.createContact('A', { waContactId: '911@c.us' });
    const deals = ds.getRepository(Deal);
    const person = { title: 'Order', contactName: 'Ravi', contactPhone: '911' };
    const linked = await deals.save({ ...person, businessId: 'A', contactId: contact.id });
    const other = await deals.save({ ...person, businessId: 'A', contactId: 'other' });
    const lastChange = new Date('2026-01-01T00:00:00Z');
    await deals.update(linked.id, { updatedAt: lastChange });

    await expect(service.deleteContact(contact.id, 'B')).rejects.toThrow('Not authorized');
    await service.deleteContact(contact.id, 'A');

    expect(await ds.getRepository(Contact).count()).toBe(0);
    expect(await deals.findOneByOrFail({ id: linked.id })).toMatchObject({
      contactId: null,
      contactName: 'Ravi',
      updatedAt: lastChange,
    });
    expect((await deals.findOneByOrFail({ id: other.id })).contactId).toBe('other');
  });

  it('counts the whole inbox of the business, or only the allowed numbers', async () => {
    expect(await service.countConversations('A')).toEqual({ total: 2, open: 1, pending: 0, closed: 1, unread: 5 });
    expect(await service.countConversations('A', { numbers: ['num-1'] })).toMatchObject({ total: 1, unread: 3 });
  });

  it('searches on the server and pages without repeating a row', async () => {
    expect(await ids({ search: 'RAVI' })).toEqual(['911@c.us']);
    expect(await ids({ search: '912' })).toEqual(['912@c.us']);
    const pages = [await ids({ limit: 1 }), await ids({ limit: 1, offset: 1 })].flat();
    expect(pages.sort()).toEqual(['911@c.us', '912@c.us']);
  });

  describe('closing and reopening', () => {
    const { CLOSED, OPEN } = ConversationStatus;
    const load = () => service.findOneConversation(a1.id, 'A');
    beforeEach(() => askRating.mockClear());

    it('asks for a rating once in 30 days, and never when told not to', async () => {
      await service.updateConversation(a1.id, 'A', { status: CLOSED, askRating: false });
      expect(askRating).not.toHaveBeenCalled();
      for (let i = 0; i < 2; i++) {
        await service.updateConversation(a1.id, 'A', { status: OPEN });
        await service.updateConversation(a1.id, 'A', { status: CLOSED });
      }
      expect(askRating).toHaveBeenCalledTimes(1);
    });

    it('asks again at the next close when the question was not sent', async () => {
      askRating.mockResolvedValueOnce({ success: false, reason: 'Session not connected' });
      await service.updateConversation(a1.id, 'A', { status: CLOSED });
      await new Promise(resolve => setTimeout(resolve, 20)); // the request runs after the answer
      expect((await load()).metadata?.ratingAskedAt).toBeUndefined();
      await service.updateConversation(a1.id, 'A', { status: OPEN });
      await service.updateConversation(a1.id, 'A', { status: CLOSED });
      expect(askRating).toHaveBeenCalledTimes(2);
    });

    it('never asks a group', async () => {
      const group = await ds
        .getRepository(Conversation)
        .save({ businessId: 'A', sessionId: 'num-1', chatId: '120363@g.us' });
      await service.updateConversation(group.id, 'A', { status: CLOSED, askRating: true });
      expect(askRating).not.toHaveBeenCalled();
      expect((await service.findOneConversation(group.id, 'A')).metadata?.ratingAskedAt).toBeUndefined();
    });

    it('reopens when the customer writes, but not for a bare score after the rating question', async () => {
      await service.updateConversation(a1.id, 'A', { status: CLOSED });
      await service.reopenOnReply(await load(), ' 5 ');
      await service.reopenOnReply(await load(), '5️⃣');
      expect((await load()).status).toBe(CLOSED);
      await service.reopenOnReply(await load(), '2, nobody called me');
      expect((await load()).status).toBe(OPEN);

      // No rating was asked here, so "1" is an answer to something else.
      await service.reopenOnReply(await service.findOneConversation(a2.id, 'A'), '1');
      expect((await service.findOneConversation(a2.id, 'A')).status).toBe(OPEN);
    });
  });

  it('keeps the AI out of a chat for a person until it is closed or let go', async () => {
    const held = async () => isHeldForPerson(await service.findOneConversation(a1.id, 'A'));
    await service.holdForPerson(a1.id, 'A');
    expect((await service.findOneConversation(a1.id, 'A')).status).toBe(ConversationStatus.PENDING);
    await service.updateConversation(a1.id, 'A', { status: ConversationStatus.OPEN, assignedTo: 'asha' });
    expect(await held()).toBe(true);
    await service.updateConversation(a1.id, 'A', { assignedTo: null });
    expect(await held()).toBe(false);

    await service.holdForPerson(a1.id, 'A');
    await service.updateConversation(a1.id, 'A', { status: ConversationStatus.CLOSED });
    expect(await held()).toBe(false);
  });

  it('names a group after the group, not after whoever wrote', async () => {
    const group = await service.getOrCreateConversation('A', 'num-1', '1@g.us', 'Ravi');
    expect(group.chatName).not.toBe('Ravi');
    await service.setGroupName(group, 'Family');
    expect((await service.getOrCreateConversation('A', 'num-1', '1@g.us', 'Meena')).chatName).toBe('Family');
  });

  it('moves a chat saved without a real business to the business of its number', async () => {
    const add = (chatId: string) =>
      ds.getRepository(Conversation).save({ businessId: 'default', sessionId: 'num-9', chatId });
    const old = await add('915@c.us');
    await service.getOrCreateConversation(null, 'num-9', '915@c.us');
    await expect(service.updateConversation(old.id, 'owner', { tags: ['dnd'] })).resolves.toMatchObject({
      tags: ['dnd'],
    });
    await add('916@c.us');
    expect((await service.getOrCreateConversation('A', 'num-9', '916@c.us')).businessId).toBe('A');
    // A chat that has a real business is never moved.
    expect((await service.getOrCreateConversation('B', 'num-1', '911@c.us')).businessId).toBe('A');
  });

  it('clears the unread count of one chat', async () => {
    await service.setUnread('num-1', '911@c.us', 0);
    expect([...(await service.unreadByChat('num-1'))]).toEqual([]);
    expect([...(await service.unreadByChat('num-2'))]).toEqual([['912@c.us', 2]]);
  });

  it('exports a customer-chosen formula as text, and imports it back unchanged', async () => {
    expect(await service.exportConversationsCsv('A')).toContain(`"'=cmd()"`);
    await service.importContactsCsv('A', `waContactId,phone,name\n914@c.us,+914,"=cmd()"`);
    const csv = await service.exportContactsCsv('A');
    expect(csv).toContain(`"+914","'=cmd()"`);
    await service.importContactsCsv('A', csv);
    expect((await service.findAllContacts('A'))[0]).toMatchObject({ phone: '+914', name: '=cmd()' });
  });

  it('exported contacts with quotes, commas and line breaks import back identical', async () => {
    const contacts = [
      { waContactId: '1@c.us', phone: '+911', name: 'Ravi "RK" Shah', email: 'r@x.in', notes: 'Line 1\nLine 2, "ok"' },
      { waContactId: '2@c.us', phone: null, name: '5" pipe, black', email: null, notes: null, tags: ['vip', 'new'] },
    ];
    for (const c of contacts) await ds.getRepository(Contact).save({ businessId: 'A', tags: null, ...c });
    const result = await service.importContactsCsv('C', await service.exportContactsCsv('A'));
    expect(result).toEqual({ imported: 2, skipped: 0, errors: [] });
    const copied = await service.findAllContacts('C');
    expect(copied).toHaveLength(2);
    for (const c of contacts) expect(copied.find(x => x.waContactId === c.waContactId)).toMatchObject(c);
  });

  it('a lone quote inside a value does not swallow the next contacts', async () => {
    const csv = 'phone,name\r\n911,5" pipe\r\n912,Ravi\r\n';
    expect((await service.importContactsCsv('C', csv)).imported).toBe(2);
    expect((await service.findAllContacts('C')).map(c => c.name).sort()).toEqual(['5" pipe', 'Ravi']);
  });

  it('refuses a value that is too long, on its own row, and a file with too many rows', async () => {
    const csv = `waContactId,name\n1@c.us,${'x'.repeat(201)}\n2@c.us,Ravi`;
    const result = await service.importContactsCsv('C', csv);
    expect(result).toMatchObject({ imported: 1, skipped: 0 });
    expect(result.errors).toEqual([expect.stringMatching(/^Row 2: name must be shorter/)]);
    await expect(service.importContactsCsv('C', `phone\n${'911\n'.repeat(10_001)}`)).rejects.toThrow('10000');
    await expect(service.importContactsCsv('D', 'phone,name\n911,"Ravi\n912,Asha')).rejects.toThrow(
      BadRequestException,
    );
    expect(await service.findAllContacts('D')).toEqual([]);
  });

  it('needs a csv text in the request', () => {
    const problems = (body: object) => validateSync(plainToInstance(ImportContactsDto, body)).length;
    expect([problems({}), problems({ csv: 5 }), problems({ csv: 'phone\n911' })]).toEqual([1, 1, 0]);
  });
});
