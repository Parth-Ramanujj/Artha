import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { XPost, XUser } from '../../types/x';
import { costOf, countFor, mergePages, xCsv } from './x.ts';

const person = (id: string): XUser => ({
  id,
  username: `u${id}`,
  name: '=1+1',
  link: `https://x.com/u${id}`,
  bio: 'Agent, Surat',
  location: null,
  website: null,
  picture: null,
  verified: false,
  is_private: false,
  followers: 3,
  following: 4,
  posts: 5,
  created_at: null,
});
const post: XPost = {
  id: '9',
  link: 'https://x.com/i/status/9',
  text: 'one\ntwo',
  created_at: '2026-12-20T00:00:00.000Z',
  views: 7,
  likes: 0,
  replies: null,
  reposts: 1,
  author: { username: 'u1', name: 'Raj' },
};

test('a button shows the most its press can cost', () => {
  assert.equal(costOf('profile', 1000), '$0.01');
  assert.equal(costOf('followers', 1000), '$10.00');
  assert.equal(costOf('posts', 10), '$0.05');
  // X gives at most 100 posts at once, whatever was chosen.
  assert.equal(costOf('posts', 1000), '$0.50');
  assert.equal(costOf('search', 100), '$1.50');
  assert.equal(countFor('search', 1000), 100);
  assert.equal(countFor('following', 1000), 1000);
});

test('mergePages keeps each person once and takes the new cursor', () => {
  const both = mergePages(
    { people: [person('1'), person('2')], next_cursor: 'a' },
    { people: [person('2'), person('3')], next_cursor: null },
  );
  assert.deepEqual(
    both.people?.map(p => p.id),
    ['1', '2', '3'],
  );
  assert.equal(both.next_cursor, null);
  assert.equal(both.posts, undefined);
});

test('xCsv writes people or posts, and no formula', () => {
  assert.equal(
    xCsv({ people: [person('1')] }).split('\r\n')[1],
    `u1,'=1+1,"Agent, Surat",,,3,4,5,false,https://x.com/u1`,
  );
  assert.equal(
    xCsv({ posts: [post] }).split('\r\n')[1],
    '2026-12-20T00:00:00.000Z,u1,Raj,"one\ntwo",7,0,,1,https://x.com/i/status/9',
  );
});
