import { DataSource } from 'typeorm';
import { Business } from '../business/entities/business.entity';
import { Integration } from './entities/integration.entity';
import { SyncConfig } from './entities/sync-config.entity';
import { Contact } from '../conversation/entities/contact.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { IntegrationService } from './integration.service';
import { SyncService } from './sync.service';
import { readableBusinessIds } from './owner-scope';

describe('platform-owner rows stay with the platform owner', () => {
  let ds: DataSource;
  let integrations: IntegrationService;
  let sync: SyncService;
  let ownerWorkspace: string;
  let adminGoogle: Integration;
  let customerGoogle: Integration;
  let adminSync: SyncConfig;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Business, Integration, SyncConfig, Contact, Conversation],
      synchronize: true,
    });
    await ds.initialize();
    ownerWorkspace = (await ds.getRepository(Business).save({ name: 'Default', slug: 'default' })).id;
    await ds.getRepository(Business).save({ id: 'cust-1', name: 'Customer', slug: 'customer' });
    const repo = ds.getRepository(Integration);
    // A Google sign-in made with the super admin key is saved with no business.
    adminGoogle = await repo.save({ businessId: '', type: 'google_business', name: 'Owner Google' });
    customerGoogle = await repo.save({ businessId: 'cust-1', type: 'google_business', name: 'Customer Google' });
    adminSync = await ds.getRepository(SyncConfig).save({
      businessId: 'default',
      name: 'Owner sheet',
      provider: 'google_sheets',
      dataType: 'contacts',
      enabled: true,
    } as Partial<SyncConfig>);
    await ds.getRepository(Contact).save([
      { businessId: 'default', waContactId: 'owner@c.us', phone: '911111111111', name: 'Owner contact' },
      {
        businessId: ownerWorkspace,
        waContactId: 'owner-ws@c.us',
        phone: '913333333333',
        name: 'Owner workspace contact',
      },
      { businessId: 'cust-1', waContactId: 'cust@c.us', phone: '912222222222', name: 'Customer contact' },
    ] as Partial<Contact>[]);
    integrations = new IntegrationService(repo);
    sync = new SyncService(ds.getRepository(SyncConfig), ds.getRepository(Contact), ds.getRepository(Conversation));
  });
  afterEach(() => ds.destroy());

  it('only the owner (no business, "default" or the Default workspace) may read unowned rows', async () => {
    expect(await readableBusinessIds(ds.manager, '')).toEqual([ownerWorkspace, 'default', '']);
    expect(await readableBusinessIds(ds.manager, 'default')).toEqual([ownerWorkspace, 'default', '']);
    expect(await readableBusinessIds(ds.manager, ownerWorkspace)).toEqual([ownerWorkspace, 'default', '']);
    expect(await readableBusinessIds(ds.manager, 'cust-1')).toEqual(['cust-1']);
  });

  it("a customer cannot list or open the owner's Google connection", async () => {
    expect((await integrations.findAll('cust-1')).map(i => i.name)).toEqual(['Customer Google']);
    await expect(integrations.findOne(adminGoogle.id, 'cust-1')).rejects.toThrow('Integration not found');
    expect((await integrations.findAll(ownerWorkspace)).map(i => i.name).sort()).toEqual(['Owner Google']);
    await expect(integrations.findOne(adminGoogle.id, ownerWorkspace)).resolves.toMatchObject({ name: 'Owner Google' });
    await expect(integrations.findOne(customerGoogle.id, ownerWorkspace)).rejects.toThrow('Integration not found');
  });

  it("a customer cannot see, trigger or export the owner's sync, nor pull the owner's contacts", async () => {
    expect(await sync.findAll('cust-1')).toEqual([]);
    await expect(sync.triggerSync(adminSync.id, 'cust-1')).rejects.toThrow('Sync config not found');
    await expect(sync.exportData(adminSync.id, 'cust-1')).rejects.toThrow('Sync config not found');

    const own = await ds.getRepository(SyncConfig).save({
      businessId: 'cust-1',
      name: 'Customer sheet',
      provider: 'google_sheets',
      dataType: 'contacts',
      enabled: true,
    } as Partial<SyncConfig>);
    const exported = (await sync.exportData(own.id, 'cust-1')) as { data: Array<{ name?: string }> };
    expect(JSON.stringify(exported.data)).toContain('Customer contact');
    expect(JSON.stringify(exported.data)).not.toContain('Owner contact');
    expect(JSON.stringify(exported.data)).not.toContain('Owner workspace contact');

    const ownerExport = (await sync.exportData(adminSync.id, '')) as { data: Array<{ name?: string }> };
    expect(JSON.stringify(ownerExport.data)).toContain('Owner contact');
    expect(JSON.stringify(ownerExport.data)).toContain('Owner workspace contact');
    expect(JSON.stringify(ownerExport.data)).not.toContain('Customer contact');
  });
});
