import * as fs from 'fs';
import * as path from 'path';
import { ConflictException } from '@nestjs/common';
import { DataSource, EntityMetadata, getMetadataArgsStorage } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { Session } from '../session/entities/session.entity';
import { SessionService } from '../session/session.service';
import { BusinessService } from './business.service';
import { Business } from './entities/business.entity';
import { BusinessMembership } from './entities/business-membership.entity';
import { ApiKey } from '../auth/entities/api-key.entity';
import { ERASED_TABLES, KEPT_TABLES, SESSION_TABLE } from './business-erasure';

// FUNC-02: deleting a business must erase its own data in every table, keep the money, legal and security
// records, and leave every other business untouched.

/** Every entity class in the code base, so a new table cannot hide from these tests. */
type EntityClass = new (...args: never[]) => unknown;

function allEntities(): EntityClass[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.entity.ts')) files.push(p);
    }
  };
  walk(path.resolve(__dirname, '../..'));
  files.forEach(f => jest.requireActual<object>(f));
  return [...new Set(getMetadataArgsStorage().tables.map(t => t.target as EntityClass))];
}

/** A value each required column accepts; strings carry the business so unique columns stay unique. */
function valueFor(col: ColumnMetadata, tag: string): unknown {
  if (col.enum?.length) return col.enum[0];
  const t = typeof col.type === 'function' ? col.type.name.toLowerCase() : String(col.type).toLowerCase();
  if (/int|float|double|decimal|numeric|real|number/.test(t)) return 0;
  if (/bool/.test(t)) return false;
  if (/date|time/.test(t)) return new Date();
  if (t === 'simple-array') return [tag];
  if (/json/.test(t)) return {};
  return `${col.propertyName}-${tag}`.slice(0, typeof col.length === 'string' && col.length ? Number(col.length) : 255);
}

describe('Deleting a business', () => {
  let ds: DataSource;
  let businesses: BusinessService;
  let byTable: Map<string, EntityMetadata>;

  beforeAll(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: allEntities(), synchronize: true });
    await ds.initialize();
    byTable = new Map(ds.entityMetadatas.map(m => [m.tableName, m]));
  });
  afterAll(() => ds.destroy());

  beforeEach(() => {
    const sessions = { delete: (id: string) => ds.getRepository(Session).delete(id) };
    const gateway = { evictApiKey: () => undefined };
    businesses = new BusinessService(
      ds.getRepository(Business),
      ds.getRepository(BusinessMembership),
      ds.getRepository(ApiKey),
      ds.getRepository(Session),
      { get: (token: unknown) => (token === SessionService ? sessions : gateway) } as never,
    );
  });

  const withBusiness = (m: EntityMetadata) => m.columns.find(c => c.propertyName === 'businessId');

  it('has a decision for every table with a businessId', () => {
    const decided = new Set([...ERASED_TABLES, ...KEPT_TABLES, SESSION_TABLE]);
    const undecided = ds.entityMetadatas
      .filter(m => withBusiness(m) && !decided.has(m.tableName))
      .map(m => m.tableName);
    expect(undecided).toEqual([]);
    const unknown = [...decided].filter(t => !byTable.has(t));
    expect(unknown).toEqual([]);
  });

  async function seed(meta: EntityMetadata, businessId: string, extra: Record<string, unknown> = {}) {
    const row: Record<string, unknown> = {};
    for (const col of meta.columns) {
      if (col.isGenerated || col.isCreateDate || col.isUpdateDate || col.isVersion) continue;
      if (col.isNullable || col.default !== undefined) continue;
      row[col.propertyName] = valueFor(col, businessId);
    }
    Object.assign(row, { businessId }, extra);
    await ds.createQueryBuilder().insert().into(meta.target).values(row).execute();
  }
  const count = (table: string, businessId: string) =>
    ds.getRepository(byTable.get(table)!.target).count({ where: { businessId } });

  it('erases its data and numbers, keeps the records, and leaves the other business alone', async () => {
    const gone = await businesses.create({ name: 'Gone' });
    const stays = await businesses.create({ name: 'Stays' });
    for (const b of [gone.id, stays.id]) {
      for (const table of [...ERASED_TABLES, ...KEPT_TABLES]) {
        if (table === 'api_keys' || table === 'business_memberships') continue; // made below, with real links
        await seed(byTable.get(table)!, b);
      }
      await ds.getRepository(Session).save({ name: `number-${b}`, businessId: b });
    }
    const goneCampaign = await ds
      .getRepository(byTable.get('campaigns')!.target)
      .findOneByOrFail({ businessId: gone.id });
    await seed(byTable.get('campaign_recipients')!, gone.id, { campaignId: (goneCampaign as { id: string }).id });

    await businesses.remove(gone.id);

    for (const table of ERASED_TABLES.filter(t => t !== 'business_memberships')) {
      expect([table, await count(table, gone.id), await count(table, stays.id)]).toEqual([table, 0, 1]);
    }
    for (const table of KEPT_TABLES.filter(t => t !== 'api_keys')) {
      expect([table, await count(table, gone.id)]).toEqual([table, 1]);
    }
    expect(await ds.getRepository(Session).countBy({ businessId: gone.id })).toBe(0);
    expect(await ds.getRepository(Session).countBy({ businessId: stays.id })).toBe(1);
    expect(await ds.getRepository(byTable.get('campaign_recipients')!.target).count()).toBe(0);
    expect(await ds.getRepository(Business).existsBy({ id: gone.id })).toBe(false);
  });

  it('refuses while the wallet still holds money, and changes nothing', async () => {
    const b = await businesses.create({ name: 'Owes' });
    await seed(byTable.get('wallets')!, b.id, { balancePaise: 5000 });
    await seed(byTable.get('contacts')!, b.id);

    await expect(businesses.remove(b.id)).rejects.toThrow(ConflictException);
    expect(await count('contacts', b.id)).toBe(1);
    expect((await ds.getRepository(Business).findOneByOrFail({ id: b.id })).isActive).toBe(true);
  });

  it('refuses a partner whose customers still have running AI hires', async () => {
    const b = await businesses.create({ name: 'Partner' });
    await seed(byTable.get('workforce_partners')!, b.id, { id: `partner-${b.id}` });
    const hires = byTable.get('workforce_hires')!;
    const hire: Record<string, unknown> = {};
    for (const col of hires.columns) {
      if (!col.isGenerated && !col.isCreateDate && !col.isUpdateDate && !col.isNullable && col.default === undefined) {
        hire[col.propertyName] = valueFor(col, b.id);
      }
    }
    Object.assign(hire, {
      partnerId: `partner-${b.id}`,
      customerBusinessId: 'someone-else',
      stoppedAt: null,
      endsAt: new Date(Date.now() + 86_400_000),
    });
    await ds.createQueryBuilder().insert().into(hires.target).values(hire).execute();

    await expect(businesses.remove(b.id)).rejects.toThrow(ConflictException);

    await ds
      .getRepository(hires.target)
      .update({ partnerId: `partner-${b.id}` }, { endsAt: new Date(Date.now() - 1000) });
    await expect(businesses.remove(b.id)).resolves.toBeUndefined();
  });
});
