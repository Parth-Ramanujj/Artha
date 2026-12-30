import { emptyProfile, mergeProfiles, phoneKey, ProfileBrief, ProfileData, searchText } from './scraper-profile-data';

const SITE = 'https://ravi-insurance.in';
const OTHER = 'https://kiran-advisors.in';
const source = (url: string, title = 'A site') => ({
  key: `site:${new URL(url).hostname}`,
  kind: 'site' as const,
  url,
  title,
  pages: 2,
  readAt: '2026-12-29T00:00:00.000Z',
});
const profile = (over: Partial<ProfileData>): ProfileData => ({ ...emptyProfile(), ...over });
const aBrief = (category: string): ProfileBrief => ({
  category,
  sells: [],
  buyers: [],
  places: [],
  buyerInterests: [],
  alikeInterests: [],
  from: [SITE],
  madeAt: '2026-12-30T00:00:00.000Z',
});

describe('phoneKey', () => {
  it.each([
    ['+91 98765 43210', '9876543210'],
    ['98765 43210', '9876543210'],
    ['09876543210', '9876543210'],
    ['079-2550', '0792550'],
    ['call us', ''],
  ])('reads %s as %s', (written, key) => expect(phoneKey(written)).toBe(key));
});

describe('mergeProfiles', () => {
  it('keeps one phone however it is written, and one email whatever its case', () => {
    const merged = mergeProfiles(
      profile({
        phones: [{ value: '+91 98765 43210', from: SITE }],
        emails: [{ value: 'Ravi@Ravi-Insurance.in', from: SITE }],
      }),
      profile({
        phones: [
          { value: '98765 43210', from: OTHER },
          { value: '09876543210', from: OTHER },
          { value: 'call us', from: OTHER },
        ],
        emails: [{ value: 'ravi@ravi-insurance.in', from: OTHER }],
      }),
    );
    expect(merged.phones).toEqual([{ value: '+91 98765 43210', from: SITE }]);
    expect(merged.emails).toEqual([{ value: 'Ravi@Ravi-Insurance.in', from: SITE }]);
  });

  it('cuts each list to its limit', () => {
    const phones = Array.from({ length: 25 }, (_, i) => ({
      value: `98765432${String(i).padStart(2, '0')}`,
      from: SITE,
    }));
    const people = Array.from({ length: 205 }, (_, i) => ({
      name: `P${i}`,
      phones: [],
      emails: [],
      details: '',
      from: SITE,
    }));
    const merged = mergeProfiles(emptyProfile(), profile({ phones, people, notes: Array(12).fill('n') as string[] }));
    expect(merged.phones).toHaveLength(20);
    expect(merged.people).toHaveLength(200);
    expect(merged.notes).toHaveLength(10);
  });

  it('lets a new read of a source replace what its last read gave, and nothing else', () => {
    const old = profile({
      phones: [
        { value: '98250 11111', from: SITE },
        { value: '98250 22222', from: OTHER },
      ],
      accounts: [
        { platform: 'instagram', handle: 'ravi', url: 'https://www.instagram.com/ravi/', from: 'given' },
        { platform: 'facebook', handle: 'oldpage', url: 'https://www.facebook.com/oldpage', from: SITE },
      ],
      people: [{ name: 'Left The Firm', phones: ['98250 33333'], emails: [], details: '', from: `${SITE}/team` }],
      links: [{ url: 'https://linktr.ee/ravi', text: 'All links', from: SITE }],
      sources: [source(SITE, 'Old title'), source(OTHER)],
      about: 'Old words',
      notes: ['an old note'],
    });
    const merged = mergeProfiles(
      old,
      profile({
        phones: [{ value: '98250 99999', from: SITE }],
        sources: [source(SITE, 'New title')],
        notes: ['a new note'],
      }),
    );
    expect(merged.phones.map(p => p.value)).toEqual(['98250 22222', '98250 99999']);
    expect(merged.accounts.map(a => a.handle)).toEqual(['ravi']);
    expect(merged.people).toEqual([]);
    expect(merged.links).toEqual([]);
    expect(merged.sources.map(s => s.title)).toEqual(['New title', 'A site']);
    expect(merged.about).toBe('Old words');
    expect(merged.notes).toEqual(['a new note']);
  });

  it('drops empty values and people who are nobody', () => {
    const merged = mergeProfiles(
      emptyProfile(),
      profile({
        names: [
          { value: '  ', from: SITE },
          { value: 'Ravi Insurance', from: SITE },
          { value: 'ravi insurance', from: OTHER },
        ],
        people: [
          { name: '', phones: [], emails: [], details: 'Agent', from: SITE },
          { name: '', phones: ['98250 11111'], emails: [], details: '', from: SITE },
        ],
        keywords: ['Insurance', 'insurance', 'LIC'],
      }),
    );
    expect(merged.names).toEqual([{ value: 'Ravi Insurance', from: SITE }]);
    expect(merged.people).toHaveLength(1);
    expect(merged.keywords).toEqual(['Insurance', 'LIC']);
  });

  it('keeps the brief through a new build', () => {
    const brief = aBrief('Insurance agency');
    expect(mergeProfiles(profile({ brief }), profile({})).brief).toEqual(brief);
  });

  it('takes the older profile’s brief when both have one, and the only one when one has', () => {
    const old = aBrief('Insurance agency');
    const fresh = aBrief('Dental clinic');
    expect(mergeProfiles(profile({ brief: old }), profile({ brief: fresh })).brief).toEqual(old);
    expect(mergeProfiles(profile({}), profile({ brief: fresh })).brief).toEqual(fresh);
  });

  it('adds no brief key when neither side has one', () => {
    expect('brief' in mergeProfiles(emptyProfile(), emptyProfile())).toBe(false);
  });
});

describe('searchText', () => {
  it('holds what a profile is found by, in lower case and phones as digits', () => {
    const text = searchText(
      'Ravi Insurance',
      profile({
        emails: [{ value: 'Hello@Ravi-Insurance.in', from: SITE }],
        phones: [{ value: '+91 98765 43210', from: SITE }],
        keywords: ['LIC agent'],
        about: 'Life and health cover',
        accounts: [
          { platform: 'instagram', handle: 'ravi.insure', url: 'https://www.instagram.com/ravi.insure/', from: SITE },
        ],
        sources: [source(SITE)],
        people: [
          { name: 'Kiran Shah', phones: ['98250 22222'], emails: ['kiran@ravi-insurance.in'], details: '', from: SITE },
        ],
      }),
    );
    for (const part of [
      'ravi insurance',
      'hello@ravi-insurance.in',
      '919876543210',
      'lic agent',
      'life and health cover',
      'ravi.insure',
      ' ravi-insurance.in',
      'kiran shah',
      '9825022222',
    ])
      expect(text).toContain(part);
    expect(text).not.toContain('site:');
  });

  it('cuts the words at 20,000 characters, and never a phone or an email', () => {
    const about = 'word '.repeat(10_000);
    expect(searchText('x', profile({ about })).length).toBe(20_000);
    const people = [
      { name: 'Kiran Shah', phones: ['98250 22222'], emails: ['kiran@ravi-insurance.in'], details: '', from: SITE },
    ];
    expect(searchText('x', profile({ about, people }))).toMatch(/ 9825022222 kiran@ravi-insurance\.in$/);
  });

  it('holds the words of the brief', () => {
    const brief = { ...aBrief('Clinic'), sells: ['Dental Implants'], buyerInterests: ['Oral hygiene'] };
    const text = searchText('Smile Care', profile({ about: 'We care for you', brief }));
    expect(text).toContain('dental implants');
    expect(text).toContain('oral hygiene');
    expect(searchText('Smile Care', profile({ about: 'We care for you' }))).not.toContain('dental');
  });
});
