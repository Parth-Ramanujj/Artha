import { stateOf, stateOfGstin } from './india-states';
import {
  cancelProblem,
  financialYear,
  invoiceNumber,
  isAhead,
  moveProblem,
  reconcile,
  slaOf,
  splitTax,
  zoneOf,
} from './order-rules';

const now = new Date('2026-12-30T10:00:00+05:30');
const inHours = (h: number) => new Date(now.getTime() + h * 3_600_000);

describe('order rules', () => {
  it('has a time to hand over only while the order is open (worked example 5)', () => {
    const sla = (hours: number, status: 'new' | 'delivered' = 'new') =>
      slaOf({ status, dispatchBy: inHours(hours) }, now);
    expect([sla(11), sla(13), sla(-1), sla(12), sla(-1, 'delivered')]).toEqual([
      'at_risk',
      'ok',
      'breached',
      'ok',
      null,
    ]);
  });

  it('compares a payment with a tolerance of ₹5 (worked example 6)', () => {
    expect([49_600, 49_000, 51_000, 49_500, 50_501].map(paid => reconcile(50_000, paid, 500))).toEqual([
      'matched',
      'short',
      'over',
      'matched',
      'over',
    ]);
  });

  it('starts the financial year on 1 April in India (worked example 7)', () => {
    expect(financialYear(new Date('2026-03-31T12:00:00+05:30'))).toBe('25-26');
    expect(financialYear(new Date('2026-04-01T12:00:00+05:30'))).toBe('26-27');
    // Still 31 March in UTC.
    expect(financialYear(new Date('2026-04-01T00:10:00+05:30'))).toBe('26-27');
    expect(financialYear(new Date('2099-04-01T12:00:00+05:30'))).toBe('99-00');
    expect(invoiceNumber('26-27', 1)).toBe('INV/26-27/00001');
    expect(invoiceNumber('26-27', 999_999)).toHaveLength(16);
  });

  it('splits the tax by state, and the parts always add up (worked example 8)', () => {
    const seller = stateOfGstin('24AAACC1206D1ZM')!;
    expect(seller.name).toBe('Gujarat');
    const tax = (state: string, paise = 118_000, gst = 18) =>
      splitTax(paise, gst, stateOf(state)!.code === seller.code);
    expect(tax('GUJARAT')).toEqual({ taxablePaise: 100_000, cgstPaise: 9000, sgstPaise: 9000, igstPaise: 0 });
    expect(tax('Maharashtra')).toEqual({ taxablePaise: 100_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 18_000 });
    for (const gst of [0, 0.25, 3, 5, 12, 18, 28, 40])
      for (let paise = 0; paise < 3000; paise += 7)
        for (const state of ['Gujarat', 'Goa']) {
          const t = tax(state, paise, gst);
          expect(t.taxablePaise + t.cgstPaise + t.sgstPaise + t.igstPaise).toBe(paise);
          expect(t.cgstPaise).toBe(t.sgstPaise);
        }
  });

  it('knows a state by its name, its codes and the usual other spellings', () => {
    const names = [
      'gujarat',
      'IN-GJ',
      'GJ',
      '24-Gujarat',
      'Orissa',
      'Tamilnadu',
      'Jammu & Kashmir',
      'NEW DELHI',
      'Pondicherry',
    ];
    expect(names.map(n => stateOf(n)?.name)).toEqual([
      'Gujarat',
      'Gujarat',
      'Gujarat',
      'Gujarat',
      'Odisha',
      'Tamil Nadu',
      'Jammu and Kashmir',
      'Delhi',
      'Puducherry',
    ]);
    expect([stateOf('California'), stateOf(''), stateOf(null), stateOfGstin('99AAACC1206D1ZM')]).toEqual([
      null,
      null,
      null,
      null,
    ]);
    // Old Daman and Diu, and Andhra Pradesh before Telangana.
    expect([stateOfGstin('25')?.code, stateOfGstin('28')?.code]).toEqual(['26', '37']);
  });

  it('moves only forward, and needs a tracking number to ship', () => {
    expect(moveProblem('new', 'packed', null)).toBeNull();
    expect(moveProblem('accepted', 'delivered', 'AWB1')).toBeNull();
    expect(moveProblem('packed', 'shipped', null)).toContain('AWB');
    expect(moveProblem('new', 'delivered', null)).toContain('AWB');
    expect(moveProblem('packed', 'accepted', null)).toContain('already packed');
    expect(moveProblem('packed', 'packed', null)).toContain('already packed');
    for (const ended of ['cancelled', 'returned', 'rto'] as const)
      expect(moveProblem(ended, 'shipped', 'AWB1')).toContain('cannot change');
    expect([isAhead('shipped', 'new'), isAhead('new', 'shipped'), isAhead('shipped', 'cancelled')]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('cancels only an open order, and says what to do instead', () => {
    expect((['new', 'accepted', 'packed'] as const).map(cancelProblem)).toEqual([null, null, null]);
    expect(cancelProblem('shipped')).toContain('Record a return or an RTO');
    expect(cancelProblem('delivered')).toContain('Record a return or an RTO');
    expect(cancelProblem('cancelled')).toBe('This order is already cancelled.');
  });

  it('finds the zone from the PIN codes, then the states, else the usual one', () => {
    const pickup = { pincode: '380001', state: 'Gujarat' };
    const zone = (pincode: string | null, state: string | null) => zoneOf(pickup, { pincode, state }, 'national');
    expect(zone('380054', null)).toBe('local');
    expect(zone('395003', 'GJ')).toBe('regional');
    expect(zoneOf(pickup, { pincode: '400001', state: 'Maharashtra' }, 'local')).toBe('national');
    expect(zoneOf(pickup, { pincode: null, state: null }, 'regional')).toBe('regional');
    expect(zoneOf(undefined, pickup, 'regional')).toBe('regional');
  });
});
