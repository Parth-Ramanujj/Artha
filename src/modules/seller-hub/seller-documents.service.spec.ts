import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DataSource, Repository } from 'typeorm';
import { LoggerService } from '../../common/services/logger.service';
import type { StorageService } from '../../common/storage/storage.service';
import type { AuditService } from '../audit/audit.service';
import { SaveSellerDocumentDto } from './dto/seller-document.dto';
import { SellerDocument } from './entities/seller-document.entity';
import { SellerDocumentsService } from './seller-documents.service';
import { DOCUMENT_TYPES, REQUIREMENT_KEYS } from './seller-platforms';

const AADHAAR = 'Do not save an Aadhaar number here. Use another ID, such as a passport or driving licence.';
const FSSAI = 'This FSSAI number is not valid. It has 14 digits and starts with 1 or 2.';

const PDF = Buffer.from('%PDF-1.7\nPAN ABCDE1234F');
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const WEBP = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 and the picture', 'latin1');

/** The storage as the service sees it, with the files in a Map. */
function fakeStorage() {
  const files = new Map<string, Buffer>();
  return {
    files,
    isRemote: false,
    isS3Available: jest.fn(() => false),
    putFile: jest.fn((key: string, data: Buffer) => Promise.resolve(void files.set(key, data))),
    getFile: jest.fn((key: string) => {
      const data = files.get(key);
      return data ? Promise.resolve(data) : Promise.reject(Object.assign(new Error('gone'), { code: 'ENOENT' }));
    }),
    deleteFile: jest.fn((key: string) => Promise.resolve(void files.delete(key))),
  };
}

describe('SellerDocumentsService', () => {
  const env = { ...process.env };
  let ds: DataSource;
  let repo: Repository<SellerDocument>;
  let storage: ReturnType<typeof fakeStorage>;
  let logInfo: jest.Mock;
  let service: SellerDocumentsService;

  beforeEach(async () => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'test-key-for-unit-tests';
    storage = fakeStorage();
    logInfo = jest.fn(() => Promise.resolve(null));
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SellerDocument],
      synchronize: true,
    }).initialize();
    repo = ds.getRepository(SellerDocument);
    service = new SellerDocumentsService(
      repo,
      storage as unknown as StorageService,
      { logInfo } as unknown as AuditService,
    );
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    process.env = { ...env };
    await ds.destroy();
  });

  it('creates with trimmed texts, and lists by type and then by age', async () => {
    const licence = await service.create('biz-a', {
      type: 'fssai',
      label: ' Kitchen ',
      number: ' 10012022000123 ',
      expiresOn: '2027-01-31',
      notes: '  ',
    });
    expect(licence).toMatchObject({
      businessId: 'biz-a',
      type: 'fssai',
      label: 'Kitchen',
      number: '10012022000123',
      expiresOn: '2027-01-31',
      notifiedStage: null,
      notes: null,
    });
    const newer = await service.create('biz-a', { type: 'brand_proof', label: 'Newer' });
    const older = await service.create('biz-a', { type: 'brand_proof', label: 'Older' });
    await repo.update(newer.id, { createdAt: new Date('2026-12-02') });
    await repo.update(older.id, { createdAt: new Date('2026-12-01') });

    const { items } = await service.list('biz-a');
    expect(items.map(d => d.id)).toEqual([older.id, newer.id, licence.id]);
    expect(await service.list('biz-b')).toEqual({ items: [], canUpload: true, uploadBlockedReason: null });
  });

  it('keeps 50 documents per business and refuses the 51st', async () => {
    for (let i = 0; i < 50; i++) await service.create('biz-a', { type: 'brand_proof', label: `Brand ${i}` });
    await expect(service.create('biz-a', { type: 'logo' })).rejects.toThrow(
      new BadRequestException('You can keep 50 documents. Delete one first.'),
    );
    expect((await service.list('biz-a')).items).toHaveLength(50);
    await service.create('biz-b', { type: 'logo' });
    await service.remove('biz-a', (await service.list('biz-a')).items[0].id);
    await service.create('biz-a', { type: 'logo' });
  });

  it('changes only what was sent, and clears with null or an empty text', async () => {
    const { id } = await service.create('biz-a', {
      type: 'iec',
      label: 'Export',
      number: 'IEC-1',
      expiresOn: '2027-01-31',
      notes: 'First',
    });
    await repo.update(id, { notifiedStage: 30 });

    expect(await service.update('biz-a', id, { type: 'iec', notes: 'Second' })).toMatchObject({
      label: 'Export',
      number: 'IEC-1',
      expiresOn: '2027-01-31',
      notifiedStage: 30,
      notes: 'Second',
    });
    expect(
      await service.update('biz-a', id, { type: 'tan', label: ' ', number: null, notes: '', expiresOn: null }),
    ).toMatchObject({ type: 'tan', label: null, number: null, expiresOn: null, notes: null });
  });

  it('starts the warnings again for a new date, not for the same one', async () => {
    const { id } = await service.create('biz-a', { type: 'iec', expiresOn: '2027-01-31' });
    await repo.update(id, { notifiedStage: 7 });
    expect(await service.update('biz-a', id, { type: 'iec', expiresOn: '2027-01-31' })).toMatchObject({
      notifiedStage: 7,
    });
    expect(await service.update('biz-a', id, { type: 'iec', expiresOn: '2028-01-31' })).toMatchObject({
      expiresOn: '2028-01-31',
      notifiedStage: null,
    });
  });

  it('keeps a warning that was recorded while a change was being saved', async () => {
    const { id } = await service.create('biz-a', { type: 'iec', expiresOn: '2027-01-31' });
    const find = repo.findOneBy.bind(repo);
    jest.spyOn(repo, 'findOneBy').mockImplementationOnce(async where => {
      const row = await find(where);
      await repo.update(id, { notifiedStage: 30 });
      return row;
    });
    expect(await service.update('biz-a', id, { type: 'iec', notes: 'x' })).toMatchObject({ notifiedStage: 30 });
  });

  it('answers 404 to another business on change and delete, and touches nothing', async () => {
    const { id } = await service.create('biz-a', { type: 'iec', number: 'IEC-1' });
    const missing = new NotFoundException('Document not found');
    await expect(service.update('biz-b', id, { type: 'iec', number: 'X' })).rejects.toThrow(missing);
    await expect(service.remove('biz-b', id)).rejects.toThrow(missing);
    expect((await service.list('biz-a')).items).toMatchObject([{ id, number: 'IEC-1' }]);

    await service.remove('biz-a', id);
    expect((await service.list('biz-a')).items).toEqual([]);
    await expect(service.remove('biz-a', id)).rejects.toThrow(missing);
  });

  it.each<[SaveSellerDocumentDto, string]>([
    [{ type: 'fssai', number: '30012022000123' }, FSSAI],
    [{ type: 'id_proof', number: '1234 5678 9012' }, AADHAAR],
    [{ type: 'address_proof', number: '1234-5678-9012' }, AADHAAR],
    [{ type: 'other', number: '123456789012' }, AADHAAR],
  ])('refuses %j, new or as a change', async (dto, message) => {
    await expect(service.create('biz-a', dto)).rejects.toThrow(new BadRequestException(message));
    expect((await service.list('biz-a')).items).toEqual([]);

    const { id } = await service.create('biz-a', { type: dto.type });
    await expect(service.update('biz-a', id, dto)).rejects.toThrow(new BadRequestException(message));
    expect((await service.list('biz-a')).items).toMatchObject([{ number: null }]);
  });

  it('checks the saved number when only the type changes', async () => {
    const { id } = await service.create('biz-a', { type: 'business_proof', number: '123456789012' });
    await expect(service.update('biz-a', id, { type: 'id_proof' })).rejects.toThrow(new BadRequestException(AADHAAR));
    await expect(service.update('biz-a', id, { type: 'fssai' })).rejects.toThrow(new BadRequestException(FSSAI));
    expect((await service.list('biz-a')).items).toMatchObject([{ type: 'business_proof' }]);
    expect(await service.update('biz-a', id, { type: 'id_proof', number: 'P1234567' })).toMatchObject({
      type: 'id_proof',
    });
  });

  describe('the copy of a paper', () => {
    const stored = () => [...storage.files.keys()];
    const create = () => service.create('biz-a', { type: 'pan_card', number: 'ABCDE1234F', label: 'Owner' });
    const rowOf = (id: string) => repo.findOneByOrFail({ id });

    it.each([
      ['application/pdf', 'pan_card.pdf', PDF],
      ['image/jpeg', 'pan_card.jpg', JPG],
      ['image/png', 'pan_card.png', PNG],
      ['image/webp', 'pan_card.webp', WEBP],
    ])('keeps %s encrypted, and gives it back as %s', async (mimeType, name, data) => {
      const { id } = await create();
      expect(await service.attach('biz-a', id, data, 'Asha')).toMatchObject({
        id,
        number: 'ABCDE1234F',
        hasFile: true,
        mimeType,
        sizeBytes: data.length,
        uploadedBy: 'Asha',
        uploadedAt: expect.stringMatching(/^\d{4}-.*Z$/) as string,
      });

      const [[key, bytes]] = [...storage.files];
      expect(key).toMatch(/^seller-docs\/biz-a\/[0-9a-f-]{36}\.bin$/);
      expect(bytes.includes(data.subarray(0, 3))).toBe(false);
      expect(bytes.includes(data)).toBe(false);
      expect(await service.file('biz-a', id)).toEqual({ buffer: data, mimeType, name });
    });

    it('refuses another file, whatever its name says', async () => {
      const { id } = await create();
      const refused = new BadRequestException('Upload a PDF, JPG, PNG or WebP file.');
      for (const data of [
        Buffer.from('<html><script>alert(1)</script></html>'), // sent as paper.pdf
        Buffer.from(' %PDF-1.7'),
        Buffer.from('%PDF'),
        PNG.subarray(0, 7),
        Buffer.from('RIFF\x24\x00\x00\x00WAVE'),
        Buffer.alloc(0),
      ])
        await expect(service.attach('biz-a', id, data, 'Asha')).rejects.toThrow(refused);
      expect(storage.putFile).not.toHaveBeenCalled();
      expect(await rowOf(id)).toMatchObject({ fileKey: null, mimeType: null, sizeBytes: null });
    });

    it('never gives out where the file is', async () => {
      const created = await create();
      expect(created).toMatchObject({ hasFile: false, mimeType: null, sizeBytes: null });
      const attached = await service.attach('biz-a', created.id, PDF, 'Asha');
      const updated = await service.update('biz-a', created.id, { type: 'pan_card', notes: 'x' });
      const { items } = await service.list('biz-a');
      expect([attached.hasFile, updated.hasFile, items[0].hasFile]).toEqual([true, true, true]);
      for (const row of [created, attached, updated, items[0]]) expect(row).not.toHaveProperty('fileKey');
      expect(JSON.stringify([created, attached, updated, items])).not.toContain('seller-docs');
    });

    it('replaces the old file, and deletes it last', async () => {
      const { id } = await create();
      await service.attach('biz-a', id, PDF, 'Asha');
      const [old] = stored();
      storage.deleteFile.mockImplementationOnce(async key => {
        expect(key).toBe(old);
        expect((await rowOf(id)).fileKey).not.toBe(old);
        storage.files.delete(key);
      });
      expect(await service.attach('biz-a', id, PNG, 'Asha')).toMatchObject({
        mimeType: 'image/png',
        sizeBytes: PNG.length,
      });
      expect(storage.deleteFile).toHaveBeenCalledTimes(1);
      expect(stored()).toEqual([(await rowOf(id)).fileKey]);
      expect((await service.file('biz-a', id)).buffer).toEqual(PNG);
    });

    it('still replaces when the old file cannot be deleted, and logs nothing personal', async () => {
      const { id } = await create();
      await service.attach('biz-a', id, PDF, 'Asha');
      const lines: string[] = [];
      LoggerService.setSink((_level, _context, message, meta) => lines.push(message + JSON.stringify(meta)));
      storage.deleteFile.mockRejectedValueOnce(new Error('disk'));
      try {
        await service.attach('biz-a', id, PNG, 'Asha');
      } finally {
        LoggerService.setSink(null);
      }
      expect((await service.file('biz-a', id)).buffer).toEqual(PNG);
      expect(lines.join()).toContain('Could not delete the old copy of a paper');
      expect(lines.join()).not.toMatch(/ABCDE1234F|Owner/);
    });

    it('leaves no file behind, and keeps the old one, when the paper cannot be saved', async () => {
      const { id } = await create();
      await service.attach('biz-a', id, PDF, 'Asha');
      const before = stored();
      jest.spyOn(repo, 'update').mockRejectedValueOnce(new Error('database is locked'));
      await expect(service.attach('biz-a', id, PNG, 'Asha')).rejects.toThrow('database is locked');
      expect(storage.putFile).toHaveBeenCalledTimes(2);
      expect(stored()).toEqual(before);
      expect((await service.file('biz-a', id)).buffer).toEqual(PDF);
    });

    const whileStoring = (change: () => Promise<unknown>) =>
      storage.putFile.mockImplementationOnce(async (key, data) => {
        storage.files.set(key, data);
        await change();
      });
    const changed = new ConflictException('This paper was changed in the meantime. Reload the page and try again.');

    it('does not bring back a paper that was deleted while its file was being stored', async () => {
      const { id } = await create();
      whileStoring(() => service.remove('biz-a', id));
      await expect(service.attach('biz-a', id, PDF, 'Asha')).rejects.toThrow(changed);
      expect(await repo.count()).toBe(0);
      expect(stored()).toEqual([]);
    });

    it('keeps an expiry date that was changed while the file was being stored', async () => {
      const { id } = await create();
      whileStoring(() => service.update('biz-a', id, { type: 'pan_card', expiresOn: '2028-01-31' }));
      expect(await service.attach('biz-a', id, PDF, 'Asha')).toMatchObject({ expiresOn: '2028-01-31', hasFile: true });
    });

    it.each([
      ['the first copy', false],
      ['a new copy', true],
    ])('keeps one file of two uploads of %s at the same moment', async (_name, hasOld) => {
      const { id } = await create();
      if (hasOld) await service.attach('biz-a', id, JPG, 'Asha');
      const results = await Promise.allSettled([
        service.attach('biz-a', id, PDF, 'Asha'),
        service.attach('biz-a', id, PNG, 'Asha'),
      ]);
      expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(results.find(r => r.status === 'rejected')?.reason).toEqual(changed);
      expect(stored()).toEqual([(await rowOf(id)).fileKey]);
    });

    it('answers 404 without a copy, and when the file is gone; another error is not hidden', async () => {
      const { id } = await create();
      await expect(service.file('biz-a', id)).rejects.toThrow(new NotFoundException('This paper has no copy yet.'));
      await service.attach('biz-a', id, PDF, 'Asha');
      const gone = new NotFoundException('The file is no longer on the server. Upload it again.');

      storage.getFile.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'NoSuchKey' }));
      await expect(service.file('biz-a', id)).rejects.toThrow(gone);
      storage.getFile.mockRejectedValueOnce(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
      await expect(service.file('biz-a', id)).rejects.toThrow('timeout');
      storage.files.clear();
      await expect(service.file('biz-a', id)).rejects.toThrow(gone);
      expect(logInfo).not.toHaveBeenCalledWith('seller_document_viewed', expect.anything());
    });

    it('answers 404 to another business on upload, download and delete, and touches nothing', async () => {
      const { id } = await create();
      await service.attach('biz-a', id, PDF, 'Asha');
      const before = stored();
      const missing = new NotFoundException('Document not found');
      await expect(service.attach('biz-b', id, PNG, 'Asha')).rejects.toThrow(missing);
      await expect(service.file('biz-b', id)).rejects.toThrow(missing);
      await expect(service.remove('biz-b', id)).rejects.toThrow(missing);
      expect(stored()).toEqual(before);
      expect(storage.putFile).toHaveBeenCalledTimes(1);
      expect((await service.file('biz-a', id)).buffer).toEqual(PDF);
    });

    it('records who opened it, without its number or label', async () => {
      const { id } = await create();
      await service.attach('biz-a', id, PDF, 'Asha');
      logInfo.mockClear();
      await service.file('biz-a', id);
      expect(logInfo.mock.calls).toEqual([
        ['seller_document_viewed', { metadata: { documentId: id, type: 'pan_card' } }],
      ]);
    });

    it('logs a new, a changed, a copied and a deleted paper with old and new values, without label, notes or file', async () => {
      const paper = { type: 'pan_card' as const, label: 'Asha', number: 'ABCDE1234F' };
      const { id } = await service.create('biz-a', paper);
      await service.update('biz-a', id, { type: 'pan_card', number: 'FGHIJ5678K', expiresOn: '2027-01-31' });
      await service.update('biz-a', id, { type: 'pan_card' }); // no change, no entry
      await service.attach('biz-a', id, PDF, 'Asha');
      await service.attach('biz-a', id, PDF, 'Asha'); // the same size and type is still another copy
      await service.remove('biz-a', id);
      const copy = { fileKey: '••••', mimeType: 'application/pdf', sizeBytes: PDF.length };
      const masked = { type: 'pan_card', label: '••••', number: '••••678K', expiresOn: '2027-01-31' };
      const entry = (before: object | null, after: object | null) => [
        'seller_data_changed',
        { businessId: 'biz-a', metadata: { record: 'paper', id, type: 'pan_card', before, after } },
      ];
      expect(logInfo.mock.calls).toEqual([
        entry(null, { type: 'pan_card', label: '••••', number: '••••234F' }),
        entry({ number: '••••234F', expiresOn: null }, { number: '••••678K', expiresOn: '2027-01-31' }),
        entry({ fileKey: null, mimeType: null, sizeBytes: null }, copy),
        entry({ fileKey: '••••' }, { fileKey: '••••' }),
        entry({ ...masked, ...copy }, null),
      ]);
    });

    it('deletes the file before the row, and keeps the row when that fails', async () => {
      const { id } = await create();
      await service.attach('biz-a', id, PDF, 'Asha');
      storage.deleteFile.mockRejectedValueOnce(new Error('disk'));
      await expect(service.remove('biz-a', id)).rejects.toThrow('disk');
      expect((await service.file('biz-a', id)).buffer).toEqual(PDF);

      storage.deleteFile.mockImplementationOnce(async key => {
        expect(await repo.count()).toBe(1);
        storage.files.delete(key);
      });
      await service.remove('biz-a', id);
      expect([stored(), await repo.count()]).toEqual([[], 0]);
    });

    it('does not delete a paper that got a new copy in the meantime', async () => {
      const { id } = await create();
      await service.attach('biz-a', id, PDF, 'Asha');
      storage.deleteFile.mockImplementationOnce(async key => {
        storage.files.delete(key);
        await service.attach('biz-a', id, PNG, 'Asha');
      });
      await expect(service.remove('biz-a', id)).rejects.toThrow(changed);
      expect((await service.file('biz-a', id)).buffer).toEqual(PNG);
      expect(stored()).toHaveLength(1);
    });

    const NO_KEY = 'This server cannot encrypt files yet. Set GOOGLE_TOKEN_ENCRYPTION_KEY.';
    const NO_STORAGE =
      'This server has no permanent file storage yet. You can still record the paper and its expiry date.';

    it.each([
      ['without a key', NO_KEY, false],
      ['on the live server without S3', NO_STORAGE, false],
      ['on the live server while S3 is down', NO_STORAGE, true],
      ['on a server that does not set NODE_ENV', NO_STORAGE, false],
    ])('refuses a copy %s, but still records the paper', async (name, reason, isRemote) => {
      if (reason === NO_KEY) delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
      else if (name.includes('NODE_ENV')) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = 'production';
      storage.isRemote = isRemote;
      const { id } = await create();
      expect(await service.list('biz-a')).toMatchObject({
        items: [{ id, hasFile: false }],
        canUpload: false,
        uploadBlockedReason: reason,
      });
      await expect(service.attach('biz-a', id, PDF, 'Asha')).rejects.toThrow(new ServiceUnavailableException(reason));
      expect(storage.putFile).not.toHaveBeenCalled();
      await service.remove('biz-a', id); // a paper without a copy needs no storage
      expect(await repo.count()).toBe(0);
    });

    it('takes a copy on the live server with S3', async () => {
      process.env.NODE_ENV = 'production';
      storage.isRemote = true;
      storage.isS3Available.mockReturnValue(true);
      const { id } = await create();
      expect(await service.list('biz-a')).toMatchObject({ canUpload: true, uploadBlockedReason: null });
      await service.attach('biz-a', id, PDF, 'Asha');
      expect((await service.file('biz-a', id)).buffer).toEqual(PDF);
    });

    it('keeps the paper and its copy while S3 is down', async () => {
      const { id } = await create();
      await service.attach('biz-a', id, PDF, 'Asha');
      process.env.NODE_ENV = 'production';
      storage.isRemote = true;
      const unreachable = new ServiceUnavailableException('File storage is not reachable. Try again in a few minutes.');
      await expect(service.attach('biz-a', id, PNG, 'Asha')).rejects.toThrow(
        new ServiceUnavailableException(NO_STORAGE),
      );
      await expect(service.file('biz-a', id)).rejects.toThrow(unreachable);
      await expect(service.remove('biz-a', id)).rejects.toThrow(unreachable);
      expect(await repo.count()).toBe(1);

      storage.isS3Available.mockReturnValue(true);
      expect((await service.file('biz-a', id)).buffer).toEqual(PDF);
    });
  });
});

describe('SaveSellerDocumentDto', () => {
  // The same options as the global pipe (src/config/app-validation.ts).
  const errorsOf = async (body: unknown) =>
    (
      await validate(plainToInstance(SaveSellerDocumentDto, body, { enableImplicitConversion: true }), {
        whitelist: true,
        forbidNonWhitelisted: true,
      })
    ).map(e => e.property);

  it('takes the papers, not what the business details answer', () => {
    expect(DOCUMENT_TYPES).toEqual(REQUIREMENT_KEYS.slice(5));
    expect(DOCUMENT_TYPES[0]).toBe('gst_certificate');
  });

  it('accepts a type alone, and null for the rest', async () => {
    expect(await errorsOf({ type: 'fssai' })).toEqual([]);
    expect(await errorsOf({ type: 'fssai', label: null, number: null, expiresOn: null, notes: null })).toEqual([]);
    expect(await errorsOf({ type: 'fssai', expiresOn: '2028-02-29' })).toEqual([]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['no type', { type: undefined }, 'type'],
    ['an unknown type', { type: 'aadhaar' }, 'type'],
    ['a type the business details answer', { type: 'gstin' }, 'type'],
    ['an empty date', { expiresOn: '' }, 'expiresOn'],
    ['the 29th of February of a normal year', { expiresOn: '2027-02-29' }, 'expiresOn'],
    ['a date with a time', { expiresOn: '2027-01-31T00:00:00Z' }, 'expiresOn'],
    ['a label that is too long', { label: 'x'.repeat(101) }, 'label'],
    ['a number that is too long', { number: '1'.repeat(61) }, 'number'],
    ['notes that are too long', { notes: 'x'.repeat(501) }, 'notes'],
    ['a warning stage', { notifiedStage: 0 }, 'notifiedStage'],
    ['the business of someone else', { businessId: 'biz-b' }, 'businessId'],
  ])('refuses %s', async (_name, change, property) => {
    expect(await errorsOf({ type: 'fssai', ...change })).toEqual([property]);
  });
});
