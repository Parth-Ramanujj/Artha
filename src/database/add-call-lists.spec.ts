import { DataSource } from 'typeorm';
import { AddCallLists1794550000000 } from './migrations/1794550000000-AddCallLists';
import { CallList } from '../modules/ai-calling/entities/call-list.entity';
import { CallListContact } from '../modules/ai-calling/entities/call-list-contact.entity';

describe('AddCallLists migration', () => {
  it('creates tables the entities can read and write, keeps one row per number in a list, and drops them on down', async () => {
    const ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [CallList, CallListContact],
    }).initialize();
    const qr = ds.createQueryRunner();
    await new AddCallLists1794550000000().up(qr);
    await new AddCallLists1794550000000().up(qr); // idempotent

    const list = await ds.getRepository(CallList).save({ businessId: 'b', name: 'Shops' });
    expect(list.source).toBe('dashboard');
    const contacts = ds.getRepository(CallListContact);
    const row = await contacts.save({ businessId: 'b', listId: list.id, phone: '+919876543210', company: 'Shop' });
    expect(await contacts.findOneByOrFail({ id: row.id })).toMatchObject({ status: 'new', calls: 0, lastCallAt: null });
    await expect(contacts.save({ businessId: 'b', listId: list.id, phone: '+919876543210' })).rejects.toThrow();

    await new AddCallLists1794550000000().down(qr);
    expect(await qr.hasTable('call_lists')).toBe(false);
    expect(await qr.hasTable('call_list_contacts')).toBe(false);
    await ds.destroy();
  });
});
