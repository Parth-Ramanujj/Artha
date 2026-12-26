import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { InstagramKind, InstagramMedia, InstagramResult } from '../../types/instagram';
import {
  askError,
  commentersOf,
  commentsUnderPosts,
  instagramCsv,
  kindFor,
  mediaOf,
  mergePages,
  webLink,
} from './instagram.ts';

const media = (id: string, caption = ''): InstagramMedia => ({
  id,
  link: `https://www.instagram.com/reel/${id}/`,
  type: 'video',
  product_type: 'reel',
  caption,
  published_at: '2026-12-24T15:00:04Z',
  owner: { id: '1', username: 'nike', link: null },
  audio: { title: 'Original audio' },
  stats: { like_count: 5, comment_count: 2, play_count: 90 },
});

test('mergePages adds the next page once per id, in order, and moves the cursor on', () => {
  const merged = mergePages(
    { reels: [media('a'), media('b')], next_cursor: '1', username: 'nike' },
    { reels: [media('b'), media('c')], next_cursor: null },
  );
  assert.deepEqual(
    merged.reels?.map(r => r.id),
    ['a', 'b', 'c'],
  );
  assert.equal(merged.next_cursor, null);
  assert.equal(merged.username, 'nike');
  assert.equal(merged.comments, undefined);
});

test('instagramCsv has a column per value and neutralises formulas from captions', () => {
  const [head, row] = instagramCsv('reels', { reels: [media('a', '=HYPERLINK("x"), hi')] }).split('\r\n');
  assert.equal(head, 'date,username,type,plays,likes,comments,song,caption,link,video');
  assert.equal(
    row,
    `2026-12-24T15:00:04Z,nike,reel,90,5,2,Original audio,"'=HYPERLINK(""x""), hi",https://www.instagram.com/reel/a/,`,
  );
});

test('instagramCsv writes comments and accounts', () => {
  const user = { id: '1', username: 'a', full_name: 'A', link: 'https://x.test/a', is_verified: true };
  assert.equal(
    instagramCsv('comments', { comments: [{ id: '9', text: 'nice', created_at: 'd', like_count: 3, user }] }),
    'date,username,likes,comment\r\nd,a,3,nice',
  );
  const follower = { username: 'a', followed_at: 'd', link: 'https://x.test/a' };
  assert.equal(
    instagramCsv('followers', { followers: [follower] }),
    'username,followed_at,link\r\na,d,https://x.test/a',
  );
  assert.match(instagramCsv('similar', { similar_users: [user] }), /\r\na,A,true,,,,https:\/\/x\.test\/a$/);
  assert.match(instagramCsv('profile', { ...user, follower_count: 7, post_count: 2, biography: 'hi' }), /true,7,2,hi,/);
});

test('kindFor follows a pasted link and leaves everything else as chosen', () => {
  const at = 'https://www.instagram.com';
  assert.equal(kindFor('profile', `${at}/reel/DhVeGJ2ohfv/?igsh=1`), 'post');
  assert.equal(kindFor('comments', `${at}/nike/p/DhVeGJ2ohfv/`), 'comments');
  assert.equal(kindFor('search', `${at}/share/reel/_abc12`), 'post');
  assert.equal(kindFor('post', 'instagram.com/nike'), 'profile');
  assert.equal(kindFor('reels', `${at}/nike/reels/`), 'reels');
  assert.equal(kindFor('posts', `${at}/explore/locations/212988663/new-york/`), 'location');
  assert.equal(kindFor('profile', `${at}/reels/audio/29434178742910449/`), 'song');
  assert.equal(kindFor('profile', `${at}/stories/highlights/1790/`), 'stories');
  assert.equal(kindFor('post', `${at}/explore/tags/travel/`), 'search');
  assert.equal(kindFor('commenters', `${at}/nike/`), 'commenters');
  assert.equal(kindFor('commenters', `${at}/p/DhVeGJ2ohfv/`), 'comments');
  for (const text of ['nike', '#travel', 'Ahmedabad', at, 'https://example.com/reel/x/'])
    assert.equal(kindFor('song', text), 'song');
});

const comment = (id: string, username: string, created_at = id) => ({
  id,
  text: `text ${id}`,
  created_at,
  like_count: 0,
  user: { id: username, username, link: null },
});

/** Instagram with two pages of posts (a b, c), each post with the comments given for it. */
const fakeInstagram = (under: Record<string, () => InstagramResult>) => {
  const asked: string[] = [];
  const ask = (kind: InstagramKind, text: string, cursor?: string): Promise<InstagramResult> => {
    asked.push([kind, text.replace(/.*reel\/|\/$/g, ''), cursor].filter(Boolean).join(' '));
    const user = { id: '1', username: 'nike', link: null };
    if (kind === 'posts')
      return Promise.resolve(
        cursor
          ? { user, posts: [media('c')], next_cursor: null }
          : { user, posts: [media('a'), media('b')], next_cursor: '2' },
      );
    return Promise.resolve().then(under[text.replace(/.*reel\/|\/$/g, '')]);
  };
  return { ask, asked };
};
const refuse = (status: number) => () => {
  throw Object.assign(new Error('refused'), { status });
};
const readAll = async (steps: AsyncGenerator<InstagramResult>) => {
  let last: InstagramResult = {};
  let error: unknown;
  try {
    for await (const step of steps) last = step;
  } catch (err) {
    error = err;
  }
  return { last, error };
};

test('commenters are counted over every post, without the account itself', async () => {
  const { ask } = fakeInstagram({
    a: () => ({ comments: [comment('1', 'asha'), comment('2', 'nike'), comment('5', 'ravi')] }),
    b: () => ({ comments: [comment('3', 'asha'), comment('4', 'asha')] }),
    c: () => ({ comments: [] }),
  });
  const { last } = await readAll(commentsUnderPosts(ask, 'nike'));
  assert.equal(last.unfinished, false);
  assert.deepEqual(
    commentersOf(last).map(p => [p.user.username, p.comments, p.posts.size, p.latest.id]),
    [
      ['asha', 3, 2, '4'],
      ['ravi', 1, 1, '5'],
    ],
  );
  assert.match(instagramCsv('commenters', last), /^username,.*\r\nasha,,,3,2,4,text 4,\r\nravi,,,1,1,5,text 5,$/);
});

test('a post that cannot be read is passed over, and a refusal keeps what was read and goes on from there', async () => {
  const one = () => ({ comments: [comment('1', 'asha')] });
  const gone = await readAll(commentsUnderPosts(fakeInstagram({ a: refuse(404), b: refuse(502), c: one }).ask, 'nike'));
  assert.equal(gone.error, undefined);
  assert.deepEqual([gone.last.skipped, gone.last.posts?.length], [['a', 'b'], 1]);

  const blocked = await readAll(
    commentsUnderPosts(fakeInstagram({ a: one, b: refuse(502), c: refuse(502) }).ask, 'nike'),
  );
  assert.match(String(blocked.error), /refused/);
  assert.equal(blocked.last.unfinished, true);
  assert.equal(commentersOf(blocked.last).length, 1);

  const again = fakeInstagram({ a: one, b: one, c: () => ({ comments: [comment('2', 'ravi')] }) });
  const { last } = await readAll(commentsUnderPosts(again.ask, 'nike', blocked.last));
  assert.equal(last.unfinished, false);
  assert.deepEqual(again.asked, ['posts nike', 'comments b', 'posts nike 2', 'comments c']);
  assert.deepEqual([last.skipped, last.posts?.length, commentersOf(last).length], [[], 3, 2]);
});

test('a post is read up to its newest comments, and one that repeats a page does not go on forever', async () => {
  let page = 0;
  const many = () => ({
    comments: Array.from({ length: 40 }, (_, i) => comment(`${++page}-${i}`, 'asha')),
    next_cursor: 'x',
  });
  const same = () => ({ comments: [comment('1', 'ravi')], next_cursor: 'x' });
  const { ask, asked } = fakeInstagram({ a: many, b: same, c: same });
  await readAll(commentsUnderPosts(ask, 'nike'));
  assert.equal(asked.filter(q => q.startsWith('comments a')).length, 3);
  assert.equal(asked.filter(q => q.startsWith('comments b')).length, 2);
});

test('askError says when Artha is off, and leaves the messages of the API alone', () => {
  assert.match(askError(new TypeError('Failed to fetch')), /Artha itself is not answering/);
  assert.match(askError(new Error('HTTP 502')), /Artha itself is not answering/);
  assert.equal(askError(new Error('@x not found on Instagram')), '@x not found on Instagram');
});

test('a single post is its own list, and only web links are linked', () => {
  assert.equal(mediaOf('post', media('a'))[0].id, 'a');
  assert.deepEqual(mediaOf('comments', { comments: [] }), []);
  assert.equal(webLink('javascript:alert(1)'), undefined);
  assert.equal(webLink('http://empli.fi/nike'), 'http://empli.fi/nike');
});
