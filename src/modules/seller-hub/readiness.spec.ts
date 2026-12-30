import type { SellerDocument } from './entities/seller-document.entity';
import type { SellerProfile } from './entities/seller-profile.entity';
import { readiness } from './readiness';
import { SEED_PLATFORMS, type PlatformRequirement, type RequirementKey } from './seller-platforms';

const TODAY = '2026-12-29';
const EMPTY = { addresses: [] as SellerProfile['addresses'] } as SellerProfile;
const address = (kind: 'pickup' | 'registered') => ({
  kind,
  line1: '1 MG Road',
  city: 'Surat',
  state: 'Gujarat',
  pincode: '395001',
});
const must = (...keys: RequirementKey[]): PlatformRequirement[] => keys.map(key => ({ key, need: 'must' }));
const paper = (
  type: SellerDocument['type'],
  expiresOn: string | null = null,
  proof: { number?: string | null; hasFile?: boolean } = {},
) => ({ type, expiresOn, number: '10012022000123' as string | null, hasFile: false, ...proof });

const stateOf = (key: RequirementKey, profile: Partial<SellerProfile>, papers: ReturnType<typeof paper>[] = []) =>
  readiness(must(key), { ...EMPTY, ...profile }, papers, TODAY).items[0].state;

describe('readiness', () => {
  it('is 0% for an empty profile, with every paper missing', () => {
    const requirements = must('gstin', 'gstin_or_enrolment', 'pan', 'bank', 'pickup_address', 'fssai');
    const result = readiness(requirements, EMPTY, [], TODAY);
    expect(result.percent).toBe(0);
    expect(result.items).toEqual(requirements.map(r => ({ ...r, state: 'missing' })));
  });

  const bank = { bankHolder: 'Asha', bankLast4: '1234', bankIfsc: 'HDFC0001234' };
  it.each<[RequirementKey, Partial<SellerProfile>, string]>([
    ['gstin', { gstin: '27AAPFU0939F1ZV' }, 'ready'],
    ['gstin', { enrolmentId: 'ABC123' }, 'missing'],
    ['gstin_or_enrolment', { gstin: '27AAPFU0939F1ZV' }, 'ready'],
    ['gstin_or_enrolment', { enrolmentId: 'ABC123' }, 'ready'],
    ['pan', { pan: 'AAPFU0939F' }, 'ready'],
    ['bank', bank, 'ready'],
    ['bank', { ...bank, bankHolder: null }, 'ready'],
    ['bank', { ...bank, bankLast4: null }, 'missing'],
    ['bank', { ...bank, bankIfsc: null }, 'missing'],
    ['pickup_address', { addresses: [address('registered'), address('pickup')] }, 'ready'],
    ['pickup_address', { addresses: [address('registered')] }, 'missing'],
  ])('%s with %j is %s', (key, profile, state) => {
    expect(stateOf(key, profile)).toBe(state);
  });

  it.each<[string, ReturnType<typeof paper>[], string]>([
    ['no paper', [], 'missing'],
    ['only another paper', [paper('iec')], 'missing'],
    ['no expiry date', [paper('fssai')], 'ready'],
    ['a later expiry date', [paper('fssai', '2026-12-30')], 'ready'],
    ['the last day', [paper('fssai', TODAY)], 'ready'],
    ['an expired paper', [paper('fssai', '2026-12-28')], 'expired'],
    ['neither number nor copy', [paper('fssai', null, { number: null })], 'empty'],
    ['an old one without number or copy', [paper('fssai', '2026-12-28', { number: null })], 'empty'],
    ['a copy and no number', [paper('fssai', null, { number: null, hasFile: true })], 'ready'],
    [
      'an expired one and an empty one',
      [paper('fssai', '2026-12-28'), paper('fssai', null, { number: null })],
      'expired',
    ],
    ['an expired and a valid one', [paper('fssai', '2025-01-01'), paper('fssai', '2027-01-01')], 'ready'],
  ])('a licence with %s', (_name, papers, state) => {
    expect(stateOf('fssai', {}, papers)).toBe(state);
  });

  // A seller has the trademark or the letter, never both; `brand_proof` was saved before they were two papers.
  it.each<[RequirementKey, SellerDocument['type'], string]>([
    ['trademark', 'trademark', 'ready'],
    ['trademark', 'brand_authorisation', 'ready'],
    ['trademark', 'brand_proof', 'ready'],
    ['brand_authorisation', 'brand_authorisation', 'ready'],
    ['brand_authorisation', 'brand_proof', 'ready'],
    ['brand_authorisation', 'trademark', 'missing'],
    ['brand_proof', 'trademark', 'ready'],
    ['trademark', 'logo', 'missing'],
  ])('%s with a paper %s is %s', (key, type, state) => {
    expect(stateOf(key, {}, [paper(type)])).toBe(state);
  });

  it('counts only what must be there, rounded down, and lists the rest', () => {
    const requirements: PlatformRequirement[] = [
      ...must('pan', 'fssai', 'iec'),
      { key: 'brand_proof', need: 'if', note: 'For a brand' },
      { key: 'other', need: 'must', note: 'Trade licence' },
    ];
    const profile = { ...EMPTY, pan: 'AAPFU0939F' };
    const result = readiness(requirements, profile, [paper('fssai'), paper('other')], TODAY);
    expect(result).toEqual({
      percent: 66,
      items: [
        { key: 'pan', need: 'must', state: 'ready' },
        { key: 'fssai', need: 'must', state: 'ready' },
        { key: 'iec', need: 'must', state: 'missing' },
        { key: 'brand_proof', need: 'if', note: 'For a brand', state: 'missing' },
        { key: 'other', need: 'must', note: 'Trade licence', state: 'check' },
      ],
    });
  });

  it('does not count a paper without a number and a copy', () => {
    const blank = paper('fssai', null, { number: null });
    expect(readiness(must('fssai'), EMPTY, [blank], TODAY).percent).toBe(0);
    expect(readiness(must('fssai'), EMPTY, [{ ...blank, hasFile: true }], TODAY).percent).toBe(100);
  });

  it('is 100% when nothing must be there', () => {
    const requirements: PlatformRequirement[] = [
      { key: 'iec', need: 'if' },
      { key: 'other', need: 'must', note: 'Trade licence' },
    ];
    expect(readiness(requirements, EMPTY, [], TODAY).percent).toBe(100);
    expect(readiness([], EMPTY, [], TODAY)).toEqual({ percent: 100, items: [] });
  });

  it('shows Amazon India at 100% with GSTIN, bank and pickup address', () => {
    const amazon = SEED_PLATFORMS.find(p => p.id === 'amazon-in')!;
    const profile = { ...EMPTY, ...bank, gstin: '27AAPFU0939F1ZV', addresses: [address('pickup')] };
    expect(readiness(amazon.requirements, profile, [], TODAY).percent).toBe(100);
  });
});
