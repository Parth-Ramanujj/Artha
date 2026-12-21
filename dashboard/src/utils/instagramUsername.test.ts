import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instagramUsername } from './instagramUsername.ts';

test('reads a username from @name, a plain name or a profile link', () => {
  assert.equal(instagramUsername(' @NatGeo '), 'natgeo');
  assert.equal(instagramUsername('blue.bottle_1'), 'blue.bottle_1');
  assert.equal(instagramUsername('https://www.instagram.com/bluebottle/?hl=en'), 'bluebottle');
});

test('refuses what is not one username', () => {
  for (const bad of ['', 'two words', '..', 'a'.repeat(31), 'name/../x'])
    assert.equal(instagramUsername(bad), null, bad);
});
