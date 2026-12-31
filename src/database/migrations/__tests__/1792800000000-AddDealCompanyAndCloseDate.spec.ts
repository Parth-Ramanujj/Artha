import { DataSource } from 'typeorm';
import { AddDealsAndAiAgents1786970000000 } from '../1786970000000-AddDealsAndAiAgents';
import { AddDealCompanyAndCloseDate1792800000000 } from '../1792800000000-AddDealCompanyAndCloseDate';

describe('AddDealCompanyAndCloseDate migration', () => {
  it('adds two empty columns to existing deals, may run twice, and rolls back', async () => {
    const ds = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
    const runner = ds.createQueryRunner();
    await new AddDealsAndAiAgents1786970000000().up(runner);
    await ds.query(
      `INSERT INTO "deals" ("id","businessId","title","contactName","contactPhone") VALUES ('d','b','Order','Ravi','1')`,
    );
    const migration = new AddDealCompanyAndCloseDate1792800000000();

    await migration.up(runner);
    await migration.up(runner);
    expect(await ds.query(`SELECT "title", "company", "expectedCloseDate" FROM "deals"`)).toEqual([
      { title: 'Order', company: null, expectedCloseDate: null },
    ]);

    await migration.down(runner);
    expect(await runner.hasColumn('deals', 'company')).toBe(false);
    expect(await runner.hasColumn('deals', 'expectedCloseDate')).toBe(false);
    expect(await ds.query(`SELECT "title" FROM "deals"`)).toEqual([{ title: 'Order' }]);
    await runner.release();
    await ds.destroy();
  });
});
