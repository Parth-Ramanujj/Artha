import { DataSource } from 'typeorm';
import { AddMessageCharges1788800000000 } from '../1788800000000-AddMessageCharges';
import { AddMessageChargesCostIndex1793710000000 } from '../1793710000000-AddMessageChargesCostIndex';

describe('AddMessageChargesCostIndex migration', () => {
  let ds: DataSource;
  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
    await ds.initialize();
    await new AddMessageCharges1788800000000().up(ds.createQueryRunner());
  });
  afterEach(() => ds.destroy());

  const indexes = async () =>
    (await ds.query<{ name: string }[]>(`PRAGMA index_list("message_charges")`)).map(r => r.name);

  it('serves the cost totals from the index alone, can run twice, and can be undone', async () => {
    const migration = new AddMessageChargesCostIndex1793710000000();
    await migration.up(ds.createQueryRunner());
    await migration.up(ds.createQueryRunner()); // IF NOT EXISTS
    const plan = await ds.query<{ detail: string }[]>(
      `EXPLAIN QUERY PLAN SELECT "category", "billable", COUNT(*), SUM("estimatedInr") FROM "message_charges" ` +
        `WHERE "sessionId" IN ('a') AND "createdAt" >= '2026-01-01' GROUP BY 1, 2`,
    );
    expect(plan.map(p => p.detail).join(' ')).toContain('COVERING INDEX IDX_message_charges_cost');
    await migration.down(ds.createQueryRunner());
    expect(await indexes()).not.toContain('IDX_message_charges_cost');
  });
});
