import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { YoutubeComment, YoutubeVideo } from '../../types/youtube';
import { commentersOf, duration, mergePages, youtubeCsv } from './youtube.ts';

const said = (id: string, by: string | null, on: string, text = id): YoutubeComment => ({
  id,
  text,
  picture: false,
  created_at: `2026-12-${on}T10:00:00Z`,
  likes: 0,
  video: 'v1',
  link: `https://www.youtube.com/watch?v=v1&lc=${id}`,
  reply: false,
  author: by === null ? null : { id: by, name: `@${by}`, link: `https://www.youtube.com/channel/${by}` },
});
const video = (id: string): YoutubeVideo => ({
  id,
  title: `Video, ${id}`,
  link: `https://www.youtube.com/watch?v=${id}`,
  description: null,
  image: null,
  published_at: '2026-12-01T00:00:00Z',
  duration: 'PT4M5S',
  views: 10,
  likes: null,
  comments: 3,
});

test('mergePages keeps each id once and takes the new cursor', () => {
  const both = mergePages(
    { videos: [video('a'), video('b')], next_cursor: '1' },
    { videos: [video('b'), video('c')], next_cursor: null },
  );
  assert.deepEqual(
    both.videos?.map(v => v.id),
    ['a', 'b', 'c'],
  );
  assert.equal(both.next_cursor, null);
  assert.equal(both.comments, undefined);
  // A first page without comments does not say whose they are.
  assert.equal(mergePages({ comments: [], owner: null }, { comments: [], owner: 'me' }).owner, 'me');
});

test('commentersOf shows each person once with their latest comment, without the channel itself', () => {
  const people = commentersOf({
    owner: 'me',
    comments: [
      said('1', 'raj', '20'),
      said('2', 'me', '25'),
      said('3', 'tina', '22'),
      said('4', 'raj', '24'),
      said('5', null, '26'),
    ],
  });
  assert.deepEqual(
    people.map(p => [p.author.id, p.id]),
    [
      ['raj', '4'],
      ['tina', '3'],
    ],
  );
});

test('duration reads like the player', () => {
  assert.equal(duration('PT1H2M3S'), '1:02:03');
  assert.equal(duration('PT4M5S'), '4:05');
  assert.equal(duration('PT9S'), '0:09');
  assert.equal(duration('P1DT1S'), '24:00:01');
  assert.equal(duration('P0D'), '');
  assert.equal(duration(null), '');
});

test('youtubeCsv writes what is on screen, and no formula', () => {
  const comments = [said('1', 'raj', '20', '=HYPERLINK("x")')];
  assert.equal(
    youtubeCsv('commenters', { comments }).split('\r\n')[1],
    `raj,https://www.youtube.com/channel/raj,2026-12-20T10:00:00Z,"'=HYPERLINK(""x"")",https://www.youtube.com/watch?v=v1&lc=1`,
  );
  assert.match(youtubeCsv('comments', { comments }), /^date,name,channel,reply/);
  const gif = { ...said('2', 'tina', '21'), text: null, picture: true };
  assert.match(youtubeCsv('comments', { comments: [gif] }), /,\(picture\),/);
  assert.match(youtubeCsv('videos', { videos: [video('a')] }), /"Video, a",4:05,10,,3,/);
  assert.equal(youtubeCsv('channels', { channels: [] }).split('\r\n').length, 1);
});
