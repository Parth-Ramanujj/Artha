import { DataSource } from 'typeorm';
import { AddWaBusiness1789200000000 } from '../../database/migrations/1789200000000-AddWaBusiness';
import { HardenWaBusiness1792100000000 } from '../../database/migrations/1792100000000-HardenWaBusiness';
import { AdReferral } from './entities/ad-referral.entity';
import { Invoice } from './entities/invoice.entity';
import { WaCall } from './entities/wa-call.entity';
import { invoiceHtml, invoiceTitle } from './invoice-pdf';
import { WaBusinessService } from './wa-business.service';

describe('WaBusinessService (real migrated tables)', () => {
  let ds: DataSource;
  let service: WaBusinessService;
  const notify = jest.fn().mockResolvedValue(undefined);

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [AdReferral, WaCall, Invoice] });
    await ds.initialize();
    const qr = ds.createQueryRunner();
    await new AddWaBusiness1789200000000().up(qr);
    await new HardenWaBusiness1792100000000().up(qr);
    await new HardenWaBusiness1792100000000().up(qr); // idempotent
    notify.mockClear();
    service = new WaBusinessService(
      ds.getRepository(AdReferral),
      ds.getRepository(WaCall),
      ds.getRepository(Invoice),
      { findOne: () => Promise.resolve({ businessId: 'A', name: 'Shop' }) } as never,
      { get: () => undefined } as never,
      {} as never,
      { notify } as never,
    );
  });
  afterEach(() => ds.destroy());

  const input = {
    sessionId: 's1',
    sellerName: 'Shop',
    customerName: 'Ravi',
    phone: '98765 43210',
    items: [{ name: 'Plan', qty: 1, price: 100 }],
    send: false,
    gstPercent: 18,
    status: 'paid' as const,
  };

  it('gives invoices made at the same moment different numbers, per business', async () => {
    const made = await Promise.all([1, 2, 3, 4, 5].map(() => service.createInvoice('A', input)));
    expect(made.map(i => i.number).sort()).toEqual(['INV-0001', 'INV-0002', 'INV-0003', 'INV-0004', 'INV-0005']);
    expect((await service.createInvoice('B', input)).number).toBe('INV-0001');
    expect(made[0].phone).toBe('919876543210');
  });

  it('refuses a wrong GSTIN, a short phone and a total that does not fit', async () => {
    await expect(service.createInvoice('A', { ...input, sellerGstin: 'ABC' })).rejects.toThrow('GSTIN');
    await expect(service.createInvoice('A', { ...input, phone: '12345' })).rejects.toThrow('country code');
    await expect(
      service.createInvoice('A', { ...input, items: [{ name: 'Flat', qty: 1, price: 30_000_000 }] }),
    ).rejects.toThrow('at most');
    const ok = await service.createInvoice('A', { ...input, sellerGstin: ' 24abcde1234f1z5 ' });
    expect(ok.sellerGstin).toBe('24ABCDE1234F1Z5');
  });

  it('counts an ad lead and a missed call once when Meta repeats the webhook', async () => {
    const body = (field: string, value: object) =>
      ({ entry: [{ changes: [{ field, value: { metadata: { phone_number_id: 'PN' }, ...value } }] }] }) as Record<
        string,
        unknown
      >;
    const lead = body('messages', {
      messages: [{ id: 'wamid.1', from: '9111', type: 'text', text: { body: 'hi' }, referral: { source_id: '1' } }],
    });
    const call = body('calls', {
      calls: [{ id: 'c1', from: '9111', event: 'terminate', direction: 'USER_INITIATED', status: 'FAILED' }],
    });
    for (const b of [lead, lead, call, call]) await service.onWebhook(b, ['s1']);
    expect(await ds.getRepository(AdReferral).count()).toBe(1);
    expect(await ds.getRepository(WaCall).count()).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('keeps duplicate numbers already given out, and does not stop the update', async () => {
    const qr = ds.createQueryRunner();
    await new HardenWaBusiness1792100000000().down(qr);
    const row = { ...input, businessId: 'A', number: 'INV-0001', totalPaise: 1 };
    await ds.getRepository(Invoice).insert([row, row]);
    const warn = jest.spyOn(console, 'warn').mockImplementation();
    await new HardenWaBusiness1792100000000().up(qr);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(await ds.getRepository(Invoice).countBy({ number: 'INV-0001' })).toBe(2);
  });
});

describe('invoice document', () => {
  it('is a tax invoice only with a GSTIN', () => {
    expect(invoiceTitle({ gstPercent: 18, sellerGstin: '24ABCDE1234F1Z5' })).toBe('TAX INVOICE');
    expect(invoiceTitle({ gstPercent: 18 })).toBe('INVOICE');
    expect(invoiceTitle({ gstPercent: 0, sellerGstin: '24ABCDE1234F1Z5' })).toBe('RECEIPT');
  });

  it('keeps Gujarati names and escapes HTML in them', () => {
    const html = invoiceHtml({
      number: 'INV-0001',
      date: new Date(),
      sellerName: '<script>x</script>',
      customerName: 'રવિ શાહ',
      phone: '919876543210',
      items: [{ name: 'A & B', qty: 1, price: 100 }],
      gstPercent: 18,
      status: 'paid',
    });
    expect(html).toContain('રવિ શાહ');
    expect(html).not.toContain('<script>');
    expect(html).toContain('118.00');
  });
});
