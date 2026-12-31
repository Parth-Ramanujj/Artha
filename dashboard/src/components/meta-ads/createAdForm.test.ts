import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_AD_FORM, toCreateInput, type AdForm } from './createAdForm.ts';

const valid: AdForm = {
  ...EMPTY_AD_FORM,
  name: 'Diwali',
  primaryText: 'Chat with us',
  headline: 'Free quote',
  imageBase64: 'aGVsbG8=',
};

test('valid WhatsApp form becomes the API body, India-wide when no city is picked', () => {
  const r = toCreateInput({ ...valid, dailyBudget: '1,500' });
  assert.ok('input' in r);
  assert.equal(r.input.goal, 'whatsapp');
  assert.equal(r.input.dailyBudget, 1500);
  assert.deepEqual(r.input.countries, ['IN']);
  assert.equal(r.input.websiteUrl, undefined);
});

test('cities carry the chosen radius and replace the country', () => {
  const r = toCreateInput({ ...valid, cities: [{ key: '1', name: 'Surat' }], radiusKm: 40 });
  assert.ok('input' in r);
  assert.deepEqual(r.input.cities, [{ key: '1', name: 'Surat', radiusKm: 40 }]);
  assert.equal(r.input.countries, undefined);
});

test('explains what is missing in plain words', () => {
  const err = (f: Partial<AdForm>) => {
    const r = toCreateInput({ ...valid, ...f });
    return 'error' in r ? r.error : '';
  };
  assert.match(err({ name: ' ' }), /name/);
  assert.match(err({ dailyBudget: '0' }), /budget/);
  assert.match(err({ goal: 'website', websiteUrl: 'http://x.com' }), /https/);
  assert.match(err({ ageMin: 50, ageMax: 30 }), /age/);
  assert.match(err({ startDate: '2026-12-10', endDate: '2026-12-01' }), /End date/);
  assert.match(err({ imageBase64: '' }), /image/);
});
