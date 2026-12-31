import { DataSource } from 'typeorm';
import { CallListsService, listStatusOf } from './call-lists.service';
import { AiCall, AiCallOutcome, AiCallStatus } from './entities/ai-call.entity';
import { CallList } from './entities/call-list.entity';
import { CallListContact } from './entities/call-list-contact.entity';
import type { AiCallingService } from './ai-calling.service';
import type { CallContact } from './contacts';

const CSV = [
  'Mobile,Name,Business,Description',
  '9876543210,Ramesh,Hardware shop,Sells tools in Bhavnagar',
  '9876500001,Sita,Saree shop,',
  '98765 00002,Kiran,,',
  '123,Bad,,',
].join('\n');
const file = (text = CSV) => ({ buffer: Buffer.from(text), originalname: 'shops.csv' });

describe('CallListsService', () => {
  let ds: DataSource;
  let service: CallListsService;
  let batches: { businessId: string; input: { contacts: CallContact[]; agentId?: string | null } }[];
  const listsChanged = jest.fn();
  const markOptedOut = jest.fn();

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [CallList, CallListContact, AiCall],
      synchronize: true,
    }).initialize();
    batches = [];
    listsChanged.mockReset();
    const calling = {
      sim: { listsChanged },
      markOptedOut,
      // Like the real one: the first number is skipped as opted out, the rest are queued.
      createBatch: async (businessId: string, input: { contacts: CallContact[]; agentId?: string | null }) => {
        batches.push({ businessId, input });
        const id = '99999999-9999-4999-8999-999999999999';
        await ds.getRepository(AiCall).save(
          input.contacts.map((c, i) => ({
            businessId,
            agentId: 'a1',
            batchId: id,
            phone: c.phone,
            status: i === 0 ? AiCallStatus.SKIPPED : AiCallStatus.QUEUED,
          })),
        );
        return { id, queued: input.contacts.length - 1, skipped: 1 };
      },
    } as unknown as AiCallingService;
    service = new CallListsService(ds.getRepository(CallList), ds.getRepository(CallListContact), calling);
  });

  afterEach(() => ds.destroy());

  it('saves an uploaded file as a list, with the business and its description', async () => {
    const result = await service.upload('b1', '', file(), 'phone');
    expect(result).toMatchObject({ added: 3, invalid: 1, duplicates: 0, list: { name: 'shops', source: 'phone' } });
    const { items, total } = await service.listContacts('b1', result.list.id, {});
    expect(total).toBe(3);
    expect(items.find(c => c.name === 'Ramesh')).toMatchObject({
      phone: '+919876543210',
      company: 'Hardware shop',
      about: 'Sells tools in Bhavnagar',
      status: 'new',
    });
    await expect(service.upload('b1', 'x', file('Phone\n12'), 'dashboard')).rejects.toThrow(/No valid mobile/);
  });

  it('lists with counts by status, and searches by name, business or number', async () => {
    const { list } = await service.upload('b1', 'Shops', file(), 'dashboard');
    await service.upload('b2', 'Other', file(), 'dashboard');
    const lists = await service.listLists('b1');
    expect(lists.total).toBe(1);
    expect(lists.items[0]).toMatchObject({ name: 'Shops', total: 3, counts: { new: 3 } });
    expect((await service.listContacts('b1', list.id, { q: 'saree' })).items.map(c => c.name)).toEqual(['Sita']);
    expect((await service.listContacts('b1', list.id, { q: '00002' })).items.map(c => c.name)).toEqual(['Kiran']);
  });

  it("never shows, changes, calls or deletes another business's list", async () => {
    const { list } = await service.upload('b1', 'Shops', file(), 'dashboard');
    const [row] = (await service.listContacts('b1', list.id, {})).items;
    await expect(service.listContacts('b2', list.id, {})).rejects.toThrow('List not found');
    await expect(service.updateContact('b2', list.id, row.id, { status: 'interested' })).rejects.toThrow(/not found/);
    await expect(service.callList('b2', list.id, {})).rejects.toThrow('List not found');
    await expect(service.deleteList('b2', list.id)).rejects.toThrow('List not found');
    expect(batches).toHaveLength(0);
  });

  it('AI-calls the people waiting, each told about their business, and marks the queued ones as calling', async () => {
    const { list } = await service.upload('b1', 'Shops', file(), 'dashboard');
    await service.callList('b1', list.id, { agentId: 'a1' });
    const sent = batches[0].input.contacts;
    expect(sent).toHaveLength(3);
    expect(sent.find(c => c.name === 'Ramesh')?.briefing).toContain('This person runs: Hardware shop.');
    expect(sent.find(c => c.name === 'Kiran')?.briefing).toBeNull();
    const statuses = (await service.listContacts('b1', list.id, {})).items.map(c => c.status).sort();
    expect(statuses).toEqual(['calling', 'calling', 'new']); // the first was skipped by the queue
    await service.callList('b1', list.id, {});
    expect(batches[1].input.contacts).toHaveLength(1); // only the one still new
  });

  it('takes what a call brought, keeps "do not call", and counts a later reply once', async () => {
    const { list } = await service.upload('b1', 'Shops', file(), 'dashboard');
    await service.recordCall('b1', '98765 43210', {
      status: listStatusOf(AiCallOutcome.INTERESTED),
      summary: 'Wants a listing',
      nextStep: 'Send price',
      score: 80,
      temperature: 'hot',
    });
    const row = async () => (await service.listContacts('b1', list.id, { q: 'Ramesh' })).items[0];
    expect(await row()).toMatchObject({ status: 'interested', lastSummary: 'Wants a listing', score: 80, calls: 1 });
    expect(listsChanged).toHaveBeenCalledWith('b1');
    // Not answered later: an interested person stays interested.
    await service.recordCall('b1', '+919876543210', { status: 'no_answer' });
    expect(await row()).toMatchObject({ status: 'interested', calls: 2 });
    await service.recordCall('b1', '+919876543210', { status: 'callback', summary: 'Busy', counts: false });
    expect(await row()).toMatchObject({ status: 'callback', lastSummary: 'Busy', calls: 2 });
    await service.updateContact('b1', list.id, (await row()).id, { status: 'do_not_call' });
    expect(markOptedOut).toHaveBeenCalledWith('b1', '+919876543210');
    await service.recordCall('b1', '+919876543210', { status: 'interested' });
    expect((await row()).status).toBe('do_not_call');
  });

  it('deletes a list with its people', async () => {
    const { list } = await service.upload('b1', 'Shops', file(), 'dashboard');
    await service.deleteList('b1', list.id);
    expect(await ds.getRepository(CallListContact).count()).toBe(0);
    expect(listStatusOf(AiCallOutcome.NO_CONVERSATION)).toBe('no_answer');
  });
});
