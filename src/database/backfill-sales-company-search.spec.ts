import { DataSource } from 'typeorm';
import { AddSalesAgent1788000000000 } from './migrations/1788000000000-AddSalesAgent';
import { AddSalesCompanySearch1790400000000 } from './migrations/1790400000000-AddSalesCompanySearch';
import { BackfillSalesCompanySearch1790500000000 } from './migrations/1790500000000-BackfillSalesCompanySearch';
import {
  SalesActivity,
  SalesAgentConfig,
  SalesCompany,
  SalesConversation,
  SalesOutboxItem,
  SalesProspect,
} from '../modules/sales-agent/entities/sales-agent.entity';

describe('BackfillSalesCompanySearch migration', () => {
  it('links companies found before searchId existed to the search that found them', async () => {
    const ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SalesAgentConfig, SalesCompany, SalesProspect, SalesOutboxItem, SalesConversation, SalesActivity],
      migrations: [],
    });
    await ds.initialize();
    const qr = ds.createQueryRunner();
    await new AddSalesAgent1788000000000().up(qr);
    await new AddSalesCompanySearch1790400000000().up(qr);
    const at = (min: number) => new Date(Date.UTC(2026, 10, 30, 6, min));
    const activity = ds.getRepository(SalesActivity);
    const companies = ds.getRepository(SalesCompany);
    const company = (name: string, min: number, businessId = 'b') =>
      companies.save({ businessId, name, externalId: name, signals: [], createdAt: at(min) });

    // Old searches logged when they finished: A ended 06:10, B ended 06:20.
    await company('a1', 5);
    await company('a2', 9);
    const a = await activity.save({ businessId: 'b', type: 'discover', details: { query: 'a' }, createdAt: at(10) });
    await company('b1', 15);
    const b = await activity.save({ businessId: 'b', type: 'discover', details: { query: 'b' }, createdAt: at(20) });
    await company('other-business', 15, 'c');
    // A newer search tags its own companies; the backfill must not touch them.
    const c = await activity.save({
      businessId: 'b',
      type: 'discover',
      details: { running: false },
      createdAt: at(25),
    });
    await companies.save({
      businessId: 'b',
      name: 'c1',
      externalId: 'c1',
      signals: [],
      searchId: c.id,
      createdAt: at(26),
    });

    await new BackfillSalesCompanySearch1790500000000().up(qr);

    const byName = Object.fromEntries((await companies.find()).map(x => [x.name, x.searchId]));
    expect(byName).toEqual({ a1: a.id, a2: a.id, b1: b.id, 'other-business': null, c1: c.id });
    await ds.destroy();
  });
});
