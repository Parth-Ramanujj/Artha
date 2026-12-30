import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DataSource } from 'typeorm';
import type { AuditService } from '../audit/audit.service';
import { SaveSellerProfileDto } from './dto/seller-profile.dto';
import { SellerProfile } from './entities/seller-profile.entity';
import { SellerProfileService } from './seller-profile.service';

const GSTIN = '27AAPFU0939F1ZV';
const PAN = 'AAPFU0939F';
const pickup = { kind: 'pickup', line1: '1 MG Road', city: 'Surat', state: 'Gujarat', pincode: '395001' };

// The same options as the global pipe (src/config/app-validation.ts).
const toDto = (body: unknown) => plainToInstance(SaveSellerProfileDto, body, { enableImplicitConversion: true });
const errorsOf = async (body: unknown) =>
  (await validate(toDto(body), { whitelist: true, forbidNonWhitelisted: true })).map(e => e.property);

describe('SellerProfileService', () => {
  let ds: DataSource;
  let logInfo: jest.Mock;
  let service: SellerProfileService;
  const save = (businessId: string, body: unknown) => service.save(businessId, toDto(body));

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SellerProfile],
      synchronize: true,
    }).initialize();
    logInfo = jest.fn();
    service = new SellerProfileService(ds.getRepository(SellerProfile), { logInfo } as unknown as AuditService);
  });

  afterEach(() => ds.destroy());

  it('answers an empty profile for a new business, without saving one', async () => {
    expect({ ...(await service.get('biz-a')) }).toEqual({
      businessId: 'biz-a',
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
      addresses: [],
    });
    expect(await ds.getRepository(SellerProfile).count()).toBe(0);
  });

  it('saves every field cleaned, and a later save changes only what was sent', async () => {
    const saved = await save('biz-a', {
      legalName: '  Asha Traders ',
      businessType: 'proprietor',
      gstin: ' 27aapfu0939f1zv ',
      enrolmentId: 'abc 123',
      pan: 'aapfu 0939f',
      brandName: ' Asha ',
      trademarkNo: ' 1234567 ',
      bankHolder: ' Asha Shah ',
      bankLast4: ' 1234 ',
      bankIfsc: 'hdfc 0001234',
      email: ' asha@example.com ',
      phone: '+91 98765 43210',
      addresses: [{ ...pickup, line1: ' 1 MG Road ', line2: '  ' }],
    });
    const expected = {
      businessId: 'biz-a',
      legalName: 'Asha Traders',
      businessType: 'proprietor',
      gstin: GSTIN,
      enrolmentId: 'ABC123',
      pan: PAN,
      brandName: 'Asha',
      trademarkNo: '1234567',
      bankHolder: 'Asha Shah',
      bankLast4: '1234',
      bankIfsc: 'HDFC0001234',
      email: 'asha@example.com',
      phone: '+919876543210',
      addresses: [{ ...pickup, line2: null }],
    };
    expect(saved).toMatchObject(expected);

    await save('biz-a', { brandName: 'New brand' });
    expect(await service.get('biz-a')).toMatchObject({ ...expected, brandName: 'New brand' });
  });

  it.each([[null], [''], ['   ']])('clears a field with %p', async empty => {
    const texts = {
      legalName: 'Asha Traders',
      businessType: 'llp',
      gstin: GSTIN,
      enrolmentId: 'ABC123',
      pan: PAN,
      brandName: 'Asha',
      trademarkNo: '1',
      bankHolder: 'Asha',
      bankLast4: '1234',
      bankIfsc: 'HDFC0001234',
      email: 'asha@example.com',
      phone: '9876543210',
    };
    await save('biz-a', { ...texts, addresses: [pickup] });
    const cleared = Object.fromEntries(Object.keys(texts).map(k => [k, empty]));
    expect(await errorsOf(cleared)).toEqual([]);
    await save('biz-a', cleared);
    expect(await service.get('biz-a')).toMatchObject({
      ...Object.fromEntries(Object.keys(texts).map(k => [k, null])),
      addresses: [pickup],
    });
  });

  it('empties the addresses with null', async () => {
    await save('biz-a', { addresses: [pickup] });
    expect((await save('biz-a', { addresses: null })).addresses).toEqual([]);
    expect((await service.get('biz-a')).addresses).toEqual([]);
    expect((await save('biz-b', { addresses: null })).addresses).toEqual([]);
  });

  it.each([
    [{ gstin: '27AAPFU0939F1ZO' }, 'This GSTIN is not valid. Check all 15 characters.'],
    [{ pan: 'AAPXU0939F' }, 'This PAN is not valid.'],
    [{ bankIfsc: 'HDFC1001234' }, 'This IFSC is not valid.'],
    [
      { gstin: GSTIN, pan: 'AAICP2912R' },
      'The PAN does not match the GSTIN. Characters 3 to 12 of the GSTIN are the PAN.',
    ],
  ])('refuses %j and saves nothing', async (body, message) => {
    await expect(save('biz-a', body)).rejects.toThrow(new BadRequestException(message));
    expect(await ds.getRepository(SellerProfile).count()).toBe(0);
  });

  it('checks a PAN sent alone against the GSTIN saved before', async () => {
    await save('biz-a', { gstin: GSTIN });
    await expect(save('biz-a', { pan: 'AAICP2912R' })).rejects.toThrow('The PAN does not match the GSTIN');
    expect((await service.get('biz-a')).pan).toBeNull();
    expect(await save('biz-a', { pan: PAN })).toMatchObject({ gstin: GSTIN, pan: PAN });
  });

  it('two first saves at the same time leave one row with both changes', async () => {
    await Promise.all([save('biz-a', { legalName: 'Asha Traders' }), save('biz-a', { brandName: 'Asha' })]);
    const rows = await ds.getRepository(SellerProfile).find();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ legalName: 'Asha Traders', brandName: 'Asha' });
  });

  it('a save overtaken by another one keeps that change, and does not bring back an erased row', async () => {
    const repo = ds.getRepository(SellerProfile);
    const overtakenBy = (change: () => Promise<unknown>) =>
      jest.spyOn(repo, 'findOneBy').mockImplementationOnce(async where => {
        const row = await repo.findOneByOrFail(where);
        await change();
        return row;
      });
    await save('biz-a', { legalName: 'Asha Traders', addresses: [pickup] });

    overtakenBy(() => repo.update({ businessId: 'biz-a' }, { pan: PAN }));
    expect(await save('biz-a', { brandName: 'Asha' })).toMatchObject({
      legalName: 'Asha Traders',
      pan: PAN,
      brandName: 'Asha',
      addresses: [pickup],
    });

    overtakenBy(() => repo.clear());
    logInfo.mockClear();
    await save('biz-a', { brandName: 'New brand' });
    expect(await repo.count()).toBe(0);
    expect(logInfo).not.toHaveBeenCalled();
  });

  it('logs the old and the new value of what changed, and nothing that names or reaches a person', async () => {
    await save('biz-a', { legalName: 'Asha Traders', gstin: GSTIN, bankLast4: '1234', email: 'asha@example.com' });
    await save('biz-a', { gstin: null, pan: PAN, bankLast4: '9876', email: 'new@example.com', phone: '9876543210' });
    await save('biz-a', { addresses: [pickup], bankLast4: '9876' });
    await save('biz-a', { addresses: [{ ...pickup, line2: null }], bankLast4: '9876' }); // no change, no entry
    await expect(save('biz-a', { pan: 'wrong' })).rejects.toThrow();
    const entry = (before: object | null, after: object) => [
      'seller_data_changed',
      { businessId: 'biz-a', metadata: { record: 'details', before, after } },
    ];
    expect(logInfo.mock.calls).toEqual([
      entry(null, { legalName: '••••', gstin: '••••F1ZV', bankLast4: '1234', email: '••••' }),
      entry(
        { gstin: '••••F1ZV', pan: null, bankLast4: '1234', email: '••••', phone: null },
        { gstin: null, pan: '••••939F', bankLast4: '9876', email: '••••', phone: '••••3210' },
      ),
      entry({ addresses: null }, { addresses: '••••' }),
    ]);
  });

  it('keeps two businesses apart', async () => {
    await save('biz-a', { legalName: 'A' });
    expect((await service.get('biz-b')).legalName).toBeNull();
    await save('biz-b', { legalName: 'B' });
    expect((await service.get('biz-a')).legalName).toBe('A');
    expect((await service.get('biz-b')).legalName).toBe('B');
  });
});

describe('SaveSellerProfileDto', () => {
  it('accepts an empty change, 20 addresses and an address without a second line', async () => {
    expect(await errorsOf({})).toEqual([]);
    expect(await errorsOf({ addresses: Array(20).fill(pickup) })).toEqual([]);
    expect(await errorsOf({ addresses: [{ ...pickup, line2: null }] })).toEqual([]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['21 addresses', { addresses: Array(21).fill(pickup) }, 'addresses'],
    ['an address that is empty', { addresses: [null] }, 'addresses'],
    ['one address outside a list', { addresses: pickup }, 'addresses'],
    ['an unknown kind of address', { addresses: [{ ...pickup, kind: 'home' }] }, 'addresses'],
    ['an address of spaces', { addresses: [{ ...pickup, line1: '  ' }] }, 'addresses'],
    ['an address without a city', { addresses: [{ ...pickup, city: undefined }] }, 'addresses'],
    ['a pincode of 5 digits', { addresses: [{ ...pickup, pincode: '39500' }] }, 'addresses'],
    ['a pincode that starts with 0', { addresses: [{ ...pickup, pincode: '095001' }] }, 'addresses'],
    ['an extra field in an address', { addresses: [{ ...pickup, phone: '1' }] }, 'addresses'],
    ['three last digits', { bankLast4: '123' }, 'bankLast4'],
    ['the full account number', { bankLast4: '123456789012' }, 'bankLast4'],
    ['a number for a text', { legalName: 5 }, 'legalName'],
    ['a GSTIN of 16 characters', { gstin: `${GSTIN}1` }, 'gstin'],
    ['an unknown kind of business', { businessType: 'ngo' }, 'businessType'],
    ['no email', { email: 'asha' }, 'email'],
    ['a short phone number', { phone: '12345' }, 'phone'],
    ['an Aadhaar field', { aadhaar: '123456789012' }, 'aadhaar'],
    ['the business of someone else', { businessId: 'biz-b' }, 'businessId'],
  ])('refuses %s', async (_name, body, property) => {
    expect(await errorsOf(body)).toEqual([property]);
  });
});
