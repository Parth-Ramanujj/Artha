import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import {
  ADDRESS_LABEL,
  BUSINESS_TYPE_LABEL,
  CAPABILITY_LABEL,
  CATEGORY_LABEL,
  DOCUMENT_LABEL,
  EXPIRY_LABEL,
  FEE_LABEL,
  MODE_LABEL,
  READINESS_LABEL,
  REQUIREMENT_LABEL,
  STATUS_LABEL,
  STEP_LABEL,
  ZONE_LABEL,
  dayText,
  expiryState,
  idFromName,
  isStale,
} from './labels.ts';
import { DEFAULT_IMAGE_RULES, DEFAULT_LISTING_RULES } from '../../types/sellerHub.ts';
import { feeText } from './fees.ts';
import { plainMt } from '../../i18n/plainMt.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const API = [
  'seller-platforms.ts',
  'seller-rules.ts',
  'entities/seller-profile.entity.ts',
  'seller-documents.service.ts',
]
  .map(file => readFileSync(join(SRC, '..', '..', 'src', 'modules', 'seller-hub', file), 'utf8'))
  .join('\n');

/** The texts of one list in the API's code. */
function apiList(name: string): string[] {
  const start = API.indexOf(`const ${name} = [`);
  assert.ok(start >= 0, `${name} is not in the API`);
  return [...API.slice(start, API.indexOf(']', start)).matchAll(/'(\w+)'/g)].map(m => m[1]);
}

const MAPS: [apiList: string, labels: Record<string, string>][] = [
  ['CHANNEL_STATUSES', STATUS_LABEL],
  ['PLATFORM_CATEGORIES', CATEGORY_LABEL],
  ['PLATFORM_MODES', MODE_LABEL],
  ['CAPABILITIES', CAPABILITY_LABEL],
  ['CHECKLIST_STEPS', STEP_LABEL],
  ['FEE_KINDS', FEE_LABEL],
  ['ZONES', ZONE_LABEL],
  ['REQUIREMENT_KEYS', REQUIREMENT_LABEL],
  ['BUSINESS_TYPES', BUSINESS_TYPE_LABEL],
  ['ADDRESS_KINDS', ADDRESS_LABEL],
];

for (const [list, labels] of MAPS)
  test(`the labels cover ${list} of the API, in its order`, () => {
    assert.deepEqual(Object.keys(labels), apiList(list));
  });

/** Why the server cannot keep copies: the page translates the server's own sentence. */
const BLOCKED_REASONS = [
  'This server cannot encrypt files yet. Set GOOGLE_TOKEN_ENCRYPTION_KEY.',
  'This server has no permanent file storage yet. You can still record the paper and its expiry date.',
];

test('the server still gives these reasons for refusing copies', () => {
  assert.deepEqual(
    BLOCKED_REASONS.filter(text => !API.includes(text)),
    [],
  );
});

// marketing.test.ts sees only texts written inside mt(); these reach it through a variable.
for (const lang of ['gu', 'hi'])
  test(`${lang}: every label is translated`, () => {
    const dir = join(SRC, 'i18n', 'marketing', lang);
    const catalog: Record<string, string> = Object.assign(
      {},
      ...readdirSync(dir).map(f => JSON.parse(readFileSync(join(dir, f), 'utf8'))),
    );
    const texts = [...MAPS.map(([, labels]) => labels), READINESS_LABEL, EXPIRY_LABEL, BLOCKED_REASONS].flatMap(
      labels => Object.values<string>(labels),
    );
    assert.deepEqual(
      texts.filter(text => !catalog[text]?.trim()),
      [],
    );
  });

test('a paper can be recorded for every requirement that the business details do not answer', () => {
  const answered = apiList('PROFILE_KEYS');
  assert.deepEqual(
    Object.entries(DOCUMENT_LABEL),
    Object.entries(REQUIREMENT_LABEL).filter(([key]) => !answered.includes(key)),
  );
});

test('a paper expires soon from 30 days before its last day, and has expired the day after it', () => {
  assert.equal(expiryState('2027-01-29', '2026-12-29'), null); // 31 days left
  assert.equal(expiryState('2027-01-28', '2026-12-29'), 'soon');
  assert.equal(expiryState('2026-12-29', '2026-12-29'), 'soon');
  assert.equal(expiryState('2026-12-28', '2026-12-29'), 'expired');
  assert.equal(expiryState(null, '2026-12-29'), null);
});

test('a marketplace is stale from day 91, counted in Indian dates', () => {
  assert.equal(isStale('2026-01-01', new Date('2026-04-01T12:00:00+05:30')), false); // day 90
  assert.equal(isStale('2026-01-01', new Date('2026-04-01T23:59:00+05:30')), false);
  assert.equal(isStale('2026-01-01', new Date('2026-04-02T00:01:00+05:30')), true); // day 91, still 1 April in UTC
});

test('a saved day is shown as that day in every time zone', () => {
  assert.equal(dayText('2026-12-29'), '29 Dec 2026');
});

test('the id of a new marketplace comes from its name and fits the API rule', () => {
  assert.equal(idFromName('Tata Cliq'), 'tata-cliq');
  assert.equal(idFromName('  1mg & Co. (India) '), '1mg-co-india');
  assert.equal(idFromName(`${'a'.repeat(39)} b`), 'a'.repeat(39));
});

test('the usual limits on this page are those of the API', async () => {
  const file = pathToFileURL(join(SRC, '..', '..', 'src', 'modules', 'seller-hub', 'seller-rules.ts')).href;
  const api = (await import(file)) as Record<string, unknown>;
  assert.deepEqual(api.DEFAULT_LISTING_RULES, DEFAULT_LISTING_RULES);
  assert.deepEqual(api.DEFAULT_IMAGE_RULES, DEFAULT_IMAGE_RULES);
});

test('a fee is written with its unit and its limits', () => {
  assert.equal(
    feeText({ kind: 'referral', value: 0, maxPaise: 100000 }, plainMt),
    'Commission 0% · price below ₹1,000.00',
  );
  assert.equal(
    feeText({ kind: 'shipping', value: 6000, minGrams: 500, zone: 'local', category: 'Shoes' }, plainMt),
    'Shipping ₹60.00 · Shoes · from 500 g · Same city',
  );
});
