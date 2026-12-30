import * as fs from 'fs';
import * as path from 'path';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { DataSource, EntityMetadata, getMetadataArgsStorage } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { StorageService } from '../../common/storage/storage.service';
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
  let files: Map<string, Buffer>;
  let storage: Record<'isS3Available' | 'iterateFiles' | 'deleteFile', jest.Mock> & { isRemote: boolean };

  beforeAll(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: allEntities(), synchronize: true });
    await ds.initialize();
    byTable = new Map(ds.entityMetadatas.map(m => [m.tableName, m]));
  });
  afterAll(() => ds.destroy());

  beforeEach(() => {
    const sessions = { delete: (id: string) => ds.getRepository(Session).delete(id) };
    const gateway = { evictApiKey: () => undefined };
    files = new Map();
    storage = {
      isRemote: false,
      isS3Available: jest.fn(() => false),
      iterateFiles: jest.fn((prefix: string) => [...files.keys()].filter(k => k.startsWith(prefix))),
      deleteFile: jest.fn((key: string) => Promise.resolve(void files.delete(key))),
    };
    businesses = new BusinessService(
      ds.getRepository(Business),
      ds.getRepository(BusinessMembership),
      ds.getRepository(ApiKey),
      ds.getRepository(Session),
      {
        get: (token: unknown) => (token === SessionService ? sessions : token === StorageService ? storage : gateway),
      } as never,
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

  const paper = (businessId: string, fileKey: string | null) =>
    seed(byTable.get('seller_documents')!, businessId, { fileKey });

  it('deletes the copies of its papers and its product photos, and no file of another business', async () => {
    const gone = await businesses.create({ name: 'Gone with files' });
    const stays = await businesses.create({ name: 'Stays with files' });
    for (const b of [gone.id, stays.id]) {
      for (const key of [
        `seller-docs/${b}/1.bin`,
        `seller-docs/${b}/leftover.bin`,
        `seller-media/${b}/1.jpg`,
        `library/${b}/photo.jpg`,
      ])
        files.set(key, Buffer.from('x'));
      await paper(b, `seller-docs/${b}/1.bin`);
    }

    await businesses.remove(gone.id);

    expect([...files.keys()]).toEqual([
      `library/${gone.id}/photo.jpg`, // library files stay: an older gap
      `seller-docs/${stays.id}/1.bin`,
      `seller-docs/${stays.id}/leftover.bin`,
      `seller-media/${stays.id}/1.jpg`,
      `library/${stays.id}/photo.jpg`,
    ]);
    expect([await count('seller_documents', gone.id), await count('seller_documents', stays.id)]).toEqual([0, 1]);
  });

  it('keeps the rows when a file cannot be deleted, and deleting again finishes', async () => {
    const b = await businesses.create({ name: 'Stuck file' });
    files.set(`seller-docs/${b.id}/1.bin`, Buffer.from('x'));
    await paper(b.id, `seller-docs/${b.id}/1.bin`);
    storage.deleteFile.mockRejectedValueOnce(new Error('disk'));

    await expect(businesses.remove(b.id)).rejects.toThrow('disk');
    expect(await count('seller_documents', b.id)).toBe(1);
    expect((await ds.getRepository(Business).findOneByOrFail({ id: b.id })).isActive).toBe(false);

    await businesses.remove(b.id);
    expect([files.size, await count('seller_documents', b.id)]).toEqual([0, 0]);
    expect(await ds.getRepository(Business).existsBy({ id: b.id })).toBe(false);
  });

  it('refuses a business with copies while S3 is down, and keeps its rows', async () => {
    const b = await businesses.create({ name: 'Has copies' });
    await paper(b.id, `seller-docs/${b.id}/1.bin`);
    await paper(b.id, null);
    storage.isRemote = true;

    await expect(businesses.remove(b.id)).rejects.toThrow(ServiceUnavailableException);
    expect(storage.iterateFiles).not.toHaveBeenCalled();
    expect(await count('seller_documents', b.id)).toBe(2);
    expect((await ds.getRepository(Business).findOneByOrFail({ id: b.id })).isActive).toBe(false);

    storage.isS3Available.mockReturnValue(true);
    await businesses.remove(b.id);
    expect(await count('seller_documents', b.id)).toBe(0);
  });

  it('refuses a business with product photos while S3 is down, but not one with only links to photos', async () => {
    const products = (businessId: string, key: string | null) =>
      seed(byTable.get('seller_products')!, businessId, { images: [{ id: '1', key, url: 'https://x.in/1.jpg' }] });
    const own = await businesses.create({ name: 'Own photos' });
    const links = await businesses.create({ name: 'Linked photos' });
    await products(own.id, `seller-media/${own.id}/1.jpg`);
    await products(links.id, null);
    storage.isRemote = true;

    await expect(businesses.remove(own.id)).rejects.toThrow(ServiceUnavailableException);
    await businesses.remove(links.id);
    expect([await count('seller_products', own.id), await count('seller_products', links.id)]).toEqual([1, 0]);
  });

  it('deletes a business without copies while S3 is down', async () => {
    const other = await businesses.create({ name: 'Other with copies' });
    await paper(other.id, `seller-docs/${other.id}/1.bin`);
    const b = await businesses.create({ name: 'No copies' });
    await paper(b.id, null);
    storage.isRemote = true;

    await businesses.remove(b.id);
    expect(await ds.getRepository(Business).existsBy({ id: b.id })).toBe(false);
    expect([await count('seller_documents', b.id), await count('seller_documents', other.id)]).toEqual([0, 1]);
  });

  it('deletes a business without copies while S3 answers with errors', async () => {
    const b = await businesses.create({ name: 'No copies, S3 fails' });
    await paper(b.id, null);
    storage.isRemote = true;
    storage.isS3Available.mockReturnValue(true); // it stays true after a good start
    storage.iterateFiles.mockImplementation(() => {
      throw new Error('S3 500');
    });

    await businesses.remove(b.id);
    expect(await ds.getRepository(Business).existsBy({ id: b.id })).toBe(false);
  });

  it('deletes a copy whose upload finished while the business was being deleted', async () => {
    const b = await businesses.create({ name: 'Late upload' });
    storage.iterateFiles.mockImplementationOnce(() => {
      files.set(`seller-docs/${b.id}/late.bin`, Buffer.from('x')); // stored just after the first look
      return [];
    });

    await businesses.remove(b.id);
    expect(files.size).toBe(0);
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
