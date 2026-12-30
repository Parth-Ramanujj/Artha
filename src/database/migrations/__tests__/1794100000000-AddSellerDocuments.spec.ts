import { DataSource } from 'typeorm';
import { AddSellerDocuments1794100000000 } from '../1794100000000-AddSellerDocuments';
import { AddSellerDocumentFiles1794200000000 } from '../1794200000000-AddSellerDocumentFiles';
import { SellerDocument } from '../../../modules/seller-hub/entities/seller-document.entity';
import { SellerProfile, type SellerAddress } from '../../../modules/seller-hub/entities/seller-profile.entity';

describe('AddSellerDocuments migration', () => {
  it('creates tables the entities can read and write, and drops them cleanly on down', async () => {
    const ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SellerProfile, SellerDocument],
      migrations: [],
    });
    await ds.initialize();
    const qr = ds.createQueryRunner();

    await new AddSellerDocuments1794100000000().up(qr);
    await new AddSellerDocuments1794100000000().up(qr); // idempotent
    await new AddSellerDocumentFiles1794200000000().up(qr); // the entity has these columns too

    const addresses: SellerAddress[] = [
      { kind: 'pickup', line1: '1 MG Road', city: 'Surat', state: 'Gujarat', pincode: '395001' },
    ];
    const profiles = ds.getRepository(SellerProfile);
    await profiles.insert({ businessId: 'biz-1', addresses });
    const profile = await profiles.findOneByOrFail({ businessId: 'biz-1' });
    expect(profile).toEqual({
      businessId: 'biz-1',
      legalName: null,
      businessType: null,
      gstin: null,
      enrolmentId: null,
      pan: null,
      brandName: null,
      trademarkNo: null,
      bankHolder: null,
      bankLast4: null,
      bankIfsc: null,
      email: null,
      phone: null,
      addresses,
      updatedAt: expect.any(Date) as Date,
    });
    await expect(profiles.insert({ businessId: 'biz-1', addresses: [] })).rejects.toThrow(/UNIQUE/);

    const documents = ds.getRepository(SellerDocument);
    await documents.insert({ businessId: 'biz-1', type: 'fssai' });
    expect(await documents.findOneByOrFail({ businessId: 'biz-1' })).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      businessId: 'biz-1',
      type: 'fssai',
      label: null,
      number: null,
      expiresOn: null,
      notifiedStage: null,
      notes: null,
      fileKey: null,
      mimeType: null,
      sizeBytes: null,
      uploadedAt: null,
      uploadedBy: null,
      createdAt: expect.any(Date) as Date,
      updatedAt: expect.any(Date) as Date,
    });

    // The entity, the migration and PostgreSQL's own insert must agree on these.
    const table = (name: string) => qr.getTable(name).then(t => t!);
    const defaults = [...(await table('seller_profiles')).columns, ...(await table('seller_documents')).columns]
      .filter(c => c.type === 'datetime')
      .map(c => [c.name, c.isNullable, c.default as string]);
    expect(defaults).toEqual([
      ['updatedAt', false, 'CURRENT_TIMESTAMP'],
      ['createdAt', false, 'CURRENT_TIMESTAMP'],
      ['updatedAt', false, 'CURRENT_TIMESTAMP'],
    ]);
    expect((await table('seller_documents')).indices.map(i => [i.name, i.columnNames]).sort()).toEqual([
      ['IDX_seller_documents_business', ['businessId']],
      ['IDX_seller_documents_expires', ['expiresOn']],
    ]);

    await new AddSellerDocuments1794100000000().down(qr);
    expect(await qr.hasTable('seller_documents')).toBe(false);
    expect(await qr.hasTable('seller_profiles')).toBe(false);
    await ds.destroy();
  });
});
