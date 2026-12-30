import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adsQuery, firstValues, pastedLines, PLATFORM_LABEL } from './profile.ts';
import type { ProfileAccount, ProfileData } from '../../types/profile.ts';

test('the ads list is asked for the Facebook Page number, otherwise for the name', () => {
  const of = (accounts: ProfileAccount[]) => ({ name: 'Ravi Insurance', data: { accounts } as ProfileData });
  const facebook = (handle: string): ProfileAccount => ({
    platform: 'facebook',
    handle,
    url: `https://www.facebook.com/${handle}`,
    from: 'given',
  });
  assert.equal(adsQuery(of([facebook('100064123456789')])), '100064123456789');
  assert.equal(adsQuery(of([facebook('raviinsure')])), 'Ravi Insurance');
  assert.equal(adsQuery(of([])), 'Ravi Insurance');
});

test('pasted text becomes its lines without the blank ones', () => {
  assert.deepEqual(pastedLines(' https://a.in \r\n\n  \nhttps://b.in\n'), {
    lines: ['https://a.in', 'https://b.in'],
    error: null,
  });
});

test('nothing pasted, or more than 25 lines, is refused with the reason', () => {
  assert.equal(pastedLines(' \n ').error, 'Paste at least one link.');
  assert.equal(pastedLines('a\n'.repeat(25)).error, null);
  assert.equal(pastedLines('a\n'.repeat(26)).error, 'At most 25 lines at a time. You pasted 26.');
});

test('the first values are shown, with how many more there are', () => {
  const list = ['a', 'b', 'c', 'd', 'e'].map(value => ({ value, from: 'given' }));
  assert.equal(firstValues(list), 'a, b +3');
  assert.equal(firstValues(list.slice(0, 2)), 'a, b');
  assert.equal(firstValues(list, 1), 'a +4');
  assert.equal(firstValues([]), '');
});

test('each of the nine platforms has a label', () => {
  const platforms = [
    'instagram',
    'facebook',
    'youtube',
    'x',
    'telegram',
    'threads',
    'linkedin',
    'whatsapp',
    'google_maps',
  ] as const;
  assert.deepEqual(Object.keys(PLATFORM_LABEL).sort(), [...platforms].sort());
  for (const platform of platforms) assert.ok(PLATFORM_LABEL[platform], platform);
});
