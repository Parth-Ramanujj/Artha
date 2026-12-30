import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { AddSellerHub1794000000000 } from '../1794000000000-AddSellerHub';
import { AddSellerDocuments1794100000000 } from '../1794100000000-AddSellerDocuments';
import { AddSellerDocumentFiles1794200000000 } from '../1794200000000-AddSellerDocumentFiles';
import { AddSellerCatalogAndOrders1794300000000 } from '../1794300000000-AddSellerCatalogAndOrders';

const ENTITIES = join(__dirname, '../../../modules/seller-hub/entities');
type Row = Record<string, string | number | null>;

/** Columns and indexes of every Seller Hub table, without the spelling differences that mean the same. */
async function schema(ds: DataSource) {
  const out: Record<string, unknown> = {};
  for (const { tableName } of ds.entityMetadatas) {
    const columns = await ds.query<Row[]>(`PRAGMA table_info("${tableName}")`);
    const indexes = (await ds.query<Row[]>(`PRAGMA index_list("${tableName}")`)).filter(i => i.origin === 'c');
    out[tableName] = {
      columns: columns
        .map(c => ({
          name: c.name,
          type: c.name === 'id' ? 'id' : String(c.type).toLowerCase(),
          required: c.pk || c.notnull,
          key: c.pk,
          default: String(c.dflt_value)
            .replace(/^\((.*)\)$/, '$1')
            .replace("datetime('now')", 'CURRENT_TIMESTAMP')
            .replace('false', '0')
            .replace('true', '1'),
        }))
        .sort((a, b) => String(a.name).localeCompare(String(b.name))),
      indexes: await Promise.all(
        indexes
          .sort((a, b) => String(a.name).localeCompare(String(b.name)))
          .map(async i => [
            i.name,
            i.unique,
            (await ds.query<Row[]>(`PRAGMA index_info("${i.name}")`)).map(c => c.name).join(),
          ]),
      ),
    };
  }
  return out;
}

describe('the Seller Hub migrations', () => {
  it('make exactly the tables the entities describe, twice without harm, and remove them again', async () => {
    const files = readdirSync(ENTITIES).filter(f => f.endsWith('.entity.ts'));
    const entities = files.flatMap(f =>
      Object.values(jest.requireActual<Record<string, unknown>>(join(ENTITIES, f))).filter(
        e => typeof e === 'function',
      ),
    ) as never[];
    const open = (synchronize: boolean) =>
      new DataSource({ type: 'better-sqlite3', database: ':memory:', entities, synchronize }).initialize();
    const [ds, wanted] = [await open(false), await open(true)];
    const qr = ds.createQueryRunner();
    const all = [
      new AddSellerHub1794000000000(),
      new AddSellerDocuments1794100000000(),
      new AddSellerDocumentFiles1794200000000(),
      new AddSellerCatalogAndOrders1794300000000(),
    ];
    for (const migration of [...all, ...all]) await migration.up(qr);
    expect(await schema(ds)).toEqual(await schema(wanted));

    for (const migration of [...all].reverse()) await migration.down(qr);
    expect(await qr.query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'seller%'`)).toEqual([]);
    await Promise.all([ds.destroy(), wanted.destroy()]);
  });
});
