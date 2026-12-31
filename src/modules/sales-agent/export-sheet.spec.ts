// Jest maps archiver to a mock app-wide; the streaming xlsx writer needs exceljs's real one.
jest.mock('archiver', () => jest.requireActual<object>('../../../node_modules/exceljs/node_modules/archiver'));
import ExcelJS from 'exceljs';
import { PassThrough } from 'stream';
import { DataSource } from 'typeorm';
import * as e from './entities/sales-agent.entity';
import { SalesAgentService, sheetName } from './sales-agent.service';
import { KeyedMutationQueue } from '../../common/utils/keyed-mutation-queue';

describe('sheetName', () => {
  it('builds a valid, unique Excel sheet name per search', () => {
    const used = new Set<string>();
    expect(sheetName({ business: 'Insurance agent', place: 'Surat' }, used)).toBe('Insurance agent - Surat');
    expect(sheetName({ business: 'Insurance agent', place: 'Surat' }, used)).toBe('Insurance agent - Surat (2)');
    expect(sheetName({ query: 'a/b:c*d?[e]' }, used)).toBe('a b c d e');
    expect(sheetName({}, used)).toBe('Search');
    const long = sheetName({ business: 'x'.repeat(40) }, used);
    expect(long).toHaveLength(31);
    expect(sheetName({ business: 'x'.repeat(40) }, used)).toMatch(/^x{27} \(2\)$/);
  });
});

describe('exportSearches / deleteSearches', () => {
  it('exports a sheet per search, then deletes only uncontacted data', async () => {
    const ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      synchronize: true,
      entities: [
        e.SalesAgentConfig,
        e.SalesCompany,
        e.SalesProspect,
        e.SalesOutboxItem,
        e.SalesConversation,
        e.SalesActivity,
      ],
    });
    await ds.initialize();
    const activity = ds.getRepository(e.SalesActivity);
    const companies = ds.getRepository(e.SalesCompany);
    const prospects = ds.getRepository(e.SalesProspect);
    const proto = SalesAgentService.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
    const svc = {
      activity,
      companies,
      prospects,
      discovery: { jobStatus: () => null },
      findSearches: proto.findSearches,
      exportSearches: proto.exportSearches,
      deleteSearches: proto.deleteSearches,
      deleteInTurn: proto.deleteInTurn,
      deleting: new KeyedMutationQueue(),
      log: proto.log,
    } as unknown as SalesAgentService;

    const s1 = await activity.save({ businessId: 'b', type: 'discover', details: { business: 'Gym', place: 'Surat' } });
    const s2 = await activity.save({ businessId: 'b', type: 'discover', details: { business: 'Cafe', place: 'Pune' } });
    const c1 = await companies.save({
      businessId: 'b',
      name: 'Fit',
      phone: '911',
      externalId: 'x1',
      signals: [],
      searchId: s1.id,
    });
    const c2 = await companies.save({ businessId: 'b', name: 'Bean', externalId: 'x2', signals: [], searchId: s2.id });
    await prospects.save({ businessId: 'b', companyId: c1.id, phone: '911', email: 'a@fit.in', status: 'new' });
    const talked = await prospects.save({ businessId: 'b', companyId: c2.id, phone: '912', status: 'replied' });

    const out = new PassThrough();
    const chunks: Buffer[] = [];
    out.on('data', (c: Buffer) => chunks.push(c));
    await svc.exportSearches('b', out);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.concat(chunks) as unknown as ArrayBuffer);
    expect(book.worksheets.map(w => w.name).sort()).toEqual(['Cafe - Pune', 'Gym - Surat']);
    const gym = book.getWorksheet('Gym - Surat')!;
    expect(gym.getRow(2).getCell(1).value).toBe('Fit');
    expect(gym.getRow(2).getCell(3).value).toBe('a@fit.in');

    expect(await svc.deleteSearches('b')).toEqual({ searches: 2, companies: 2, prospects: 1 });
    expect(await companies.count()).toBe(0);
    // Only how many were found is kept, for the plan's lead limit.
    expect(await activity.countBy({ type: 'discover' })).toBe(0);
    // A prospect already in a conversation stays, just unlinked.
    expect(await prospects.findOneBy({ id: talked.id })).toMatchObject({ companyId: null, status: 'replied' });
    await ds.destroy();
  });
});
