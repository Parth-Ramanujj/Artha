import { DataSource } from 'typeorm';
import { AddMessageCharges1788800000000 } from '../1788800000000-AddMessageCharges';
import { AddMessageChargesCostIndex1793710000000 } from '../1793710000000-AddMessageChargesCostIndex';
import { AddMessageChargesBusiness1793720000000 } from '../1793720000000-AddMessageChargesBusiness';

describe('AddMessageChargesBusiness migration', () => {
  let ds: DataSource;
  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
    await ds.initialize();
    await new AddMessageCharges1788800000000().up(ds.createQueryRunner());
    await new AddMessageChargesCostIndex1793710000000().up(ds.createQueryRunner());
    await ds.query(`CREATE TABLE "sessions" ("id" varchar PRIMARY KEY, "businessId" varchar NULL)`);
    await ds.query(`CREATE TABLE "businesses" ("id" varchar PRIMARY KEY, "slug" varchar)`);
    await ds.query(`INSERT INTO "businesses" VALUES ('def-id', 'default'), ('shop-id', 'shop')`);
    await ds.query(`INSERT INTO "sessions" VALUES ('customer-number', 'shop-id'), ('owner-number', NULL)`);
    for (const s of ['customer-number', 'owner-number', 'deleted-number'])
      await ds.query(`INSERT INTO "message_charges" ("id", "sessionId", "waMessageId") VALUES (?, ?, ?)`, [
        `c-${s}`,
        s,
        `w-${s}`,
      ]);
  });
  afterEach(() => ds.destroy());

  const businessOf = async () =>
    Object.fromEntries(
      (
        await ds.query<{ sessionId: string; businessId: string | null }[]>(
          `SELECT "sessionId", "businessId" FROM "message_charges"`,
        )
      ).map(r => [r.sessionId, r.businessId]),
    );
  const indexes = async () =>
    (await ds.query<{ name: string }[]>(`PRAGMA index_list("message_charges")`)).map(r => r.name);

  it("gives each charge its number's business, can run twice, and can be undone", async () => {
    const migration = new AddMessageChargesBusiness1793720000000();
    await migration.up(ds.createQueryRunner());
    await migration.up(ds.createQueryRunner());
    expect(await businessOf()).toEqual({
      'customer-number': 'shop-id',
      'owner-number': 'def-id', // a number without a business belongs to the default one
      'deleted-number': null, // nothing tells which business it had
    });
    expect(await indexes()).toContain('IDX_message_charges_business_cost');
    expect(await indexes()).not.toContain('IDX_message_charges_cost');

    await migration.down(ds.createQueryRunner());
    const columns = (await ds.query<{ name: string }[]>(`PRAGMA table_info("message_charges")`)).map(c => c.name);
    expect(columns).not.toContain('businessId');
    expect(await indexes()).toContain('IDX_message_charges_cost');
    expect(await ds.query(`SELECT COUNT(*) AS n FROM "message_charges"`)).toEqual([{ n: 3 }]);
  });
});
