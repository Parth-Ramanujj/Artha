import { DataSource } from 'typeorm';
import {
  SalesActivity,
  SalesAgentConfig,
  SalesCompany,
  SalesConversation,
  SalesOutboxItem,
  SalesProspect,
} from './entities/sales-agent.entity';
import { defaultConfig, SalesAgentService } from './sales-agent.service';

/** The service on a real database: what the in-memory fakes of sales-flow.spec cannot show. */
describe('SalesAgentService on SQLite', () => {
  let ds: DataSource;
  let service: SalesAgentService;

  beforeEach(async () => {
    const entities = [SalesAgentConfig, SalesCompany, SalesProspect, SalesOutboxItem, SalesConversation, SalesActivity];
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities, synchronize: true });
    await ds.initialize();
    await ds.getRepository(SalesAgentConfig).save(defaultConfig('biz'));
    const args: unknown[] = [[], null, null, null, null, null, ...entities.map(e => ds.getRepository(e))];
    service = new (SalesAgentService as unknown as new (...a: unknown[]) => SalesAgentService)(...args);
  });
  afterEach(() => ds.destroy());

  const prospect = (over: Partial<SalesProspect> = {}) =>
    ds.getRepository(SalesProspect).save({ businessId: 'biz', phone: '919876543210', status: 'contacted', ...over });
  const message = (p: SalesProspect, over: Partial<SalesOutboxItem> = {}) =>
    ds.getRepository(SalesOutboxItem).save({
      businessId: 'biz',
      prospectId: p.id,
      channel: 'whatsapp',
      body: 'Hi Asha',
      status: 'sent',
      sendAt: new Date(),
      ...over,
    } as SalesOutboxItem);

  it('deletes a prospect with their chat and texts, and refuses them from then on if they said stop', async () => {
    const company = await ds
      .getRepository(SalesCompany)
      .save({ businessId: 'biz', name: 'Asha Dental', phone: '919876543210', signals: [] });
    const p = await prospect({ status: 'opted_out', companyId: company.id });
    await message(p);
    await message(p, { status: 'failed' });
    const stop = { from: 'prospect' as const, text: 'STOP', at: '' };
    await ds
      .getRepository(SalesConversation)
      .save({ businessId: 'biz', prospectId: p.id, channel: 'whatsapp', thread: [stop] });

    await service.removeProspect('biz', p.id);

    expect(await ds.getRepository(SalesConversation).count()).toBe(0);
    expect(await ds.getRepository(SalesOutboxItem).find()).toEqual([expect.objectContaining({ body: '' })]);
    expect((await ds.getRepository(SalesCompany).findOneByOrFail({ id: company.id })).phone).toBe('');
    await expect(service.addProspects('biz', [{ phone: '+919876543210' }])).resolves.toMatchObject({ added: 0 });
    await expect(service.removeProspect('biz', p.id)).rejects.toThrow('Prospect not found');
  });
});
