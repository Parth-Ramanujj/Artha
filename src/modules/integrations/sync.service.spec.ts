jest.mock('dns/promises', () => ({
  lookup: jest.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
}));

jest.mock('undici', () => {
  const actual = jest.requireActual<typeof import('undici')>('undici');
  return { __esModule: true, ...actual, fetch: jest.fn() };
});

import { DataSource } from 'typeorm';
import { fetch as undiciFetch } from 'undici';
import { Business } from '../business/entities/business.entity';
import { Contact } from '../conversation/entities/contact.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { SyncConfig } from './entities/sync-config.entity';
import { SyncService } from './sync.service';

describe('CRM sync', () => {
  let ds: DataSource;
  let sync: SyncService;
  const mockFetch = undiciFetch as jest.Mock;

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Business, SyncConfig, Contact, Conversation],
      synchronize: true,
    }).initialize();
    sync = new SyncService(ds.getRepository(SyncConfig), ds.getRepository(Contact), ds.getRepository(Conversation));
    mockFetch.mockReset().mockResolvedValue({ ok: true, status: 200, statusText: 'OK' });
  });
  afterEach(async () => {
    mockFetch.mockReset();
    await ds.destroy();
  });

  const addContacts = (n: number) =>
    ds.getRepository(Contact).save(
      Array.from({ length: n }, (_, i) => ({ businessId: 'biz', waContactId: `${i}@c.us`, name: `C${i}` })),
      { chunk: 100 },
    );
  const sentBatches = () =>
    (mockFetch.mock.calls as Array<[string, { body: string }]>).map(
      ([, init]) => (JSON.parse(init.body) as { records: Array<{ name: string }> }).records,
    );
  const base = { provider: 'zoho_crm', name: 'CRM' };
  const config = { webhookUrl: 'https://crm.example.test/hook' };

  it('offers only the data it can send, and refuses anything else', async () => {
    expect(new Set(sync.getSupportedProviders().flatMap(p => p.dataTypes))).toEqual(
      new Set(['contacts', 'conversations']),
    );
    for (const dataType of ['deals', 'leads', 'tickets', 'opportunities']) {
      await expect(sync.create('biz', { ...base, dataType })).rejects.toThrow('dataType');
    }
    const saved = await sync.create('biz', { ...base, config });
    expect(saved.dataType).toBe('contacts');
    await expect(sync.update(saved.id, 'biz', { dataType: 'deals' })).rejects.toThrow('dataType');
  });

  it('a sync saved earlier for deals says so instead of sending contacts', async () => {
    await addContacts(1);
    const old = await ds.getRepository(SyncConfig).save({ ...base, businessId: 'biz', dataType: 'deals', config });
    await expect(sync.triggerSync(old.id, 'biz')).rejects.toThrow('dataType');
    await expect(sync.exportData(old.id, 'biz')).rejects.toThrow('dataType');
    expect(mockFetch).not.toHaveBeenCalled();

    await sync.update(old.id, 'biz', { dataType: 'contacts' });
    expect(await sync.triggerSync(old.id, 'biz')).toMatchObject({ success: true, recordsSynced: 1 });
  });

  it('sends every contact, 500 at a time', async () => {
    await addContacts(600);
    const { id } = await sync.create('biz', { ...base, config });
    expect(await sync.triggerSync(id, 'biz')).toMatchObject({ success: true, recordsSynced: 600 });
    expect(sentBatches().map(b => b.length)).toEqual([500, 100]);
    expect(new Set(sentBatches().flatMap(b => b.map(r => r.name))).size).toBe(600);
    expect((await sync.findOne(id, 'biz')).syncedCount).toBe(600);
  });

  it('counts only what was delivered when a later batch fails', async () => {
    await addContacts(600);
    const { id } = await sync.create('biz', { ...base, config });
    mockFetch.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, status: 500, statusText: 'Oops' });
    await expect(sync.triggerSync(id, 'biz')).rejects.toThrow('500 of 600 records were sent');
    expect(await sync.findOne(id, 'biz')).toMatchObject({ syncedCount: 500, errorCount: 1, status: 'error' });
  });

  it('exports a name that is a formula as text', async () => {
    const formula = '=HYPERLINK("https://evil.test","x")';
    await ds.getRepository(Contact).save({ businessId: 'biz', waContactId: '1@c.us', phone: '+911', name: formula });
    await ds
      .getRepository(Conversation)
      .save({ businessId: 'biz', sessionId: 's', chatId: '1@c.us', chatName: formula });
    for (const dataType of ['contacts', 'conversations']) {
      const { id } = await sync.create('biz', { ...base, dataType });
      const { data } = await sync.exportData(id, 'biz', 'csv');
      expect(data).toContain(`"'=HYPERLINK(""https://evil.test"",""x"")"`);
    }
  });

  it('reports a sync without a destination as not sent', async () => {
    await addContacts(2);
    const { id } = await sync.create('biz', base);
    expect(await sync.triggerSync(id, 'biz')).toMatchObject({ success: false, recordsSynced: 0 });
    expect(await sync.findOne(id, 'biz')).toMatchObject({ syncedCount: 0, lastSyncAt: null });
  });

  it('rejects internal/metadata URLs on create, update, and triggerSync (SSRF guard)', async () => {
    await expect(
      sync.create('biz', { ...base, config: { webhookUrl: 'http://169.254.169.254/latest' } }),
    ).rejects.toThrow('Destination address is not allowed');
    const saved = await sync.create('biz', { ...base, config });
    await expect(sync.update(saved.id, 'biz', { config: { webhookUrl: 'http://127.0.0.1:2799/x' } })).rejects.toThrow(
      'Destination address is not allowed',
    );
    await ds.getRepository(SyncConfig).update(saved.id, { config: { webhookUrl: 'http://127.0.0.1:2799/x' } });
    await expect(sync.triggerSync(saved.id, 'biz')).rejects.toThrow('Destination address is not allowed');
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
