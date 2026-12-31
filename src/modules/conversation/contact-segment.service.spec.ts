import { DataSource } from 'typeorm';
import { ContactSegment } from './entities/contact-segment.entity';
import { Contact } from './entities/contact.entity';
import { ContactSegmentService } from './contact-segment.service';

describe('ContactSegmentService tag segments', () => {
  let ds: DataSource;
  let svc: ContactSegmentService;
  beforeAll(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [ContactSegment, Contact],
      synchronize: true,
    });
    await ds.initialize();
    svc = new ContactSegmentService(ds.getRepository(ContactSegment), ds.getRepository(Contact));
    const contacts = ds.getRepository(Contact);
    const add = (waContactId: string, tags: string[], businessId = 'b1') =>
      contacts.save(contacts.create({ businessId, waContactId, tags }));
    await add('1', ['Insurance']);
    await add('2', ['mediclaim', 'vip']);
    await add('3', ['plan']); // must not match "term_plan"
    await add('4', ['insurance'], 'b2'); // another business
  });
  afterAll(() => ds.destroy());

  it('counts contacts with ANY of the tags, case-insensitive, whole tags only, own business only', async () => {
    const seg = await svc.create('b1', {
      name: 'Insurance Inquiries',
      type: 'dynamic',
      filters: { tags: ['insurance', 'term_plan', 'mediclaim'] },
    });
    expect(seg.contactCount).toBe(2);
    const people = await svc.getContacts(seg.id, 'b1');
    expect(people.map(c => c.waContactId).sort()).toEqual(['1', '2']);
  });

  it('shows how many people a segment holds now, not when it was saved', async () => {
    const contacts = ds.getRepository(Contact);
    const add = (waContactId: string, businessId = 'b3') =>
      contacts.save(contacts.create({ businessId, waContactId, name: waContactId, tags: ['new'] }));
    const [first, second, theirs] = [await add('b'), await add('a'), await add('c', 'b2')];
    const tagged = await svc.create('b3', { name: 'Tagged', filters: { tags: ['new'] } });
    const list = await svc.create('b3', {
      name: 'Hand-picked',
      type: 'static',
      staticContactIds: [first.id, second.id, theirs.id],
    });
    const noRule = await svc.create('b3', { name: 'No rule' });
    const counts = async () => Object.fromEntries((await svc.findAll('b3')).map(s => [s.name, s.contactCount]));

    expect(await counts()).toEqual({ Tagged: 2, 'Hand-picked': 2, 'No rule': 0 });
    expect((await svc.getContacts(list.id, 'b3')).map(c => c.name)).toEqual(['a', 'b']);
    expect(await svc.getContacts(noRule.id, 'b3')).toEqual([]);

    await contacts.delete(first.id);
    expect(await counts()).toEqual({ Tagged: 1, 'Hand-picked': 1, 'No rule': 0 });
    expect((await svc.findOne(tagged.id, 'b3')).contactCount).toBe(1);
  });

  it.each([
    [{ tags: 'vip' }],
    [{ tag: ['vip'] }],
    [{ tags: ['vip'], city: 'Surat' }],
    [{ hasPhone: 'yes' }],
    ['vip'],
    [{}],
    [{ tags: [] }],
    [{ tags: [' '] }],
    [{ nameContains: ' ' }],
    [{ hasEmail: false }],
  ])('holds nobody when the stored filters are %j', async filters => {
    const repo = ds.getRepository(ContactSegment);
    const { id } = await repo.save(repo.create({ businessId: 'b1', name: 'Old', filters: filters as object }));
    expect((await svc.findOne(id, 'b1')).contactCount).toBe(0);
    expect(await svc.getContacts(id, 'b1')).toEqual([]);
  });
});
