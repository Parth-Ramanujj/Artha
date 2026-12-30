import { DataSource } from 'typeorm';
import { AddSellerDocuments1794100000000 } from '../1794100000000-AddSellerDocuments';
import { AddSellerDocumentFiles1794200000000 } from '../1794200000000-AddSellerDocumentFiles';

describe('AddSellerDocumentFiles migration', () => {
  it('keeps the papers without a copy, may run twice, and rolls back', async () => {
    const ds = await new DataSource({ type: 'better-sqlite3', database: ':memory:' }).initialize();
    const runner = ds.createQueryRunner();
    await new AddSellerDocuments1794100000000().up(runner);
    await ds.query(
      `INSERT INTO "seller_documents" ("id","businessId","type","number") VALUES ('doc-1','biz-1','iec','IEC-1')`,
    );
    const migration = new AddSellerDocumentFiles1794200000000();

    await migration.up(runner);
    await migration.up(runner);
    expect(await ds.query(`SELECT "id", "number", "fileKey", "mimeType", "sizeBytes" FROM "seller_documents"`)).toEqual(
      [{ id: 'doc-1', number: 'IEC-1', fileKey: null, mimeType: null, sizeBytes: null }],
    );
    const table = (await runner.getTable('seller_documents'))!;
    expect(
      ['fileKey', 'mimeType', 'sizeBytes'].map(name => {
        const c = table.findColumnByName(name)!;
        return [c.type, c.length, c.isNullable];
      }),
    ).toEqual([
      ['varchar', '200', true],
      ['varchar', '40', true],
      ['integer', '', true],
    ]);

    await migration.down(runner);
    await migration.down(runner);
    for (const name of ['fileKey', 'mimeType', 'sizeBytes'])
      expect(await runner.hasColumn('seller_documents', name)).toBe(false);
    expect(await ds.query(`SELECT "id", "number" FROM "seller_documents"`)).toEqual([{ id: 'doc-1', number: 'IEC-1' }]);
    await runner.release();
    await ds.destroy();
  });
});
