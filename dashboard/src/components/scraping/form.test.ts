import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectContacts, EMPTY_OPTIONS, parseActions, splitList, toPageOptions } from './form.ts';

test('parseActions reads plain lines and reports the ones it cannot read', () => {
  const { actions, bad } = parseActions(
    'click .load-more\ntype #q red shoes\npress Enter\nwait 2\nscroll\n\ndance now',
  );
  assert.deepEqual(actions, [
    { type: 'click', selector: '.load-more' },
    { type: 'type', selector: '#q', text: 'red shoes' },
    { type: 'press', key: 'Enter' },
    { type: 'wait', ms: 2000 },
    { type: 'scroll' },
  ]);
  assert.deepEqual(bad, ['dance now']);
});

test('toPageOptions sends only what was set', () => {
  assert.deepEqual(toPageOptions(EMPTY_OPTIONS), {});
  assert.deepEqual(
    toPageOptions({
      ...EMPTY_OPTIONS,
      onlyMainContent: false,
      engine: 'browser',
      waitSeconds: '99',
      extractPrompt: ' prices ',
      fields: [
        { name: 'price', selector: '.price' },
        { name: '', selector: '.ignored' },
      ],
      excludeText: '.ads, .popup',
    }),
    {
      onlyMainContent: false,
      engine: 'browser',
      waitMs: 15000,
      extractPrompt: 'prices',
      fields: [{ name: 'price', selector: '.price' }],
      excludeTags: ['.ads', '.popup'],
    },
  );
});

test('collectContacts lists each contact once with its first page', () => {
  const none = { emails: [], phones: [], socials: [] };
  assert.deepEqual(
    collectContacts([
      { url: 'https://a.test/', contacts: { ...none, emails: ['x@a.test'], phones: ['+911'] } },
      { url: 'https://a.test/contact', contacts: { ...none, emails: ['x@a.test', 'y@a.test'] } },
    ]),
    [
      { kind: 'emails', value: 'x@a.test', url: 'https://a.test/' },
      { kind: 'phones', value: '+911', url: 'https://a.test/' },
      { kind: 'emails', value: 'y@a.test', url: 'https://a.test/contact' },
    ],
  );
  assert.deepEqual(splitList('a, b\n\n c'), ['a', 'b', 'c']);
});
