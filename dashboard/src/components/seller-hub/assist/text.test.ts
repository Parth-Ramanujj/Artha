import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bannedIn, savedForm, shownForm, sizeOf } from './text.ts';

test('a part is saved as the catalog keeps it, and shown one bullet on each line', () => {
  assert.equal(savedForm('bullets', ' Pure cotton \n\nCool | light\n'), 'Pure cotton|Cool, light');
  assert.equal(shownForm('bullets', 'Pure cotton|Cool, light'), 'Pure cotton\nCool, light');
  assert.equal(savedForm('keywords', 'kurta,  cotton kurta\nblue,'), 'kurta, cotton kurta, blue');
  assert.equal(savedForm('title', ' Blue\n kurta '), 'Blue kurta');
  assert.equal(savedForm('description', 'One.\n\nTwo.\n'), 'One.\n\nTwo.');
  assert.equal(shownForm('title', null), '');
});

test('bullets and keywords are counted, a title is measured', () => {
  assert.equal(sizeOf('bullets', 'a\n\nb\n'), 2);
  assert.equal(sizeOf('keywords', 'a, b\nc,'), 3);
  assert.equal(sizeOf('title', ' ab '), 2);
});

test('finds words that are not allowed: whole words, in any case and language', () => {
  assert.deepEqual(bannedIn('The BEST kurta', ['best', 'cheapest']), ['best']);
  assert.deepEqual(bannedIn('Bestow, asbestos', ['best']), []);
  assert.deepEqual(bannedIn('With free  shipping, 100% original', ['free shipping', '100% original']), [
    'free shipping',
    '100% original',
  ]);
  assert.deepEqual(bannedIn('सबसे अच्छा कुर्ता', ['अच्छा', 'कुर्त']), ['अच्छा']);
});
