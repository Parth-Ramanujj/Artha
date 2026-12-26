import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFollowers } from './followersFile.ts';

const names = async (...files: File[]) => (await readFollowers(files)).map(f => f.username);
const entry = (value: string, timestamp: number) => ({
  title: '',
  string_list_data: [{ href: `https://www.instagram.com/${value}`, value, timestamp }],
});

/** Made with Python's zipfile, laid out like Instagram's: followers_1 (packed), followers_2 (stored), following. */
const ZIP = Uint8Array.from(
  atob(
    'UEsDBBQAAAAIAFCTmV2Cr+NniAAAACwBAAA0AAAAY29ubmVjdGlvbnMvZm9sbG93ZXJzX2FuZF9mb2xsb3dpbmcvZm9sbG93ZXJzXzEuanNvbrXOQQ6DIBBA0asQ1gbqQoxexRAzqVQmBWtgKgvj3YtNE8MByvKFmfnDzgnJGd4zzivGvZkQRoeRxgkIMg86c6SAy1z6zm0wj3PQEq2xlzKlJHCJBHMAL+4vLyFaEM9z8Qbu/b1yEaE3+bNfM9etatquVqo59FGx/1YF2HDsiqqLyqrb7+Uq/QFQSwMEFAAAAAAAUJOZXXm/O2ySAAAAkgAAADQAAABjb25uZWN0aW9ucy9mb2xsb3dlcnNfYW5kX2ZvbGxvd2luZy9mb2xsb3dlcnNfMi5qc29uW3sidGl0bGUiOiAiIiwgIm1lZGlhX2xpc3RfZGF0YSI6IFtdLCAic3RyaW5nX2xpc3RfZGF0YSI6IFt7ImhyZWYiOiAiaHR0cHM6Ly93d3cuaW5zdGFncmFtLmNvbS9taW5hIiwgInZhbHVlIjogIm1pbmEiLCAidGltZXN0YW1wIjogMTc2NjY2ODYwMX1dfV1QSwMEFAAAAAgAUJOZXck2P9ttAAAAhQAAADIAAABjb25uZWN0aW9ucy9mb2xsb3dlcnNfYW5kX2ZvbGxvd2luZy9mb2xsb3dpbmcuanNvbjWMSwrDMAxErxK0LjHd5iqlGNEqsYj8wVLxIvTuUSlhNgPvzRzQSdC4Fk3cNK5VpA4uGyzT4wBjE/IKhXeC2wRq3WEUVotvNPxrqdP6s5JZ0yWEMcbMRQ23jnl+1RziJ1wXxpkc5eaL+/fpOQFQSwECFAAUAAAACABQk5ldgq/jZ4gAAAAsAQAANAAAAAAAAAAAAAAAgAEAAAAAY29ubmVjdGlvbnMvZm9sbG93ZXJzX2FuZF9mb2xsb3dpbmcvZm9sbG93ZXJzXzEuanNvblBLAQIUABQAAAAAAFCTmV15vztskgAAAJIAAAA0AAAAAAAAAAAAAACAAdoAAABjb25uZWN0aW9ucy9mb2xsb3dlcnNfYW5kX2ZvbGxvd2luZy9mb2xsb3dlcnNfMi5qc29uUEsBAhQAFAAAAAgAUJOZXck2P9ttAAAAhQAAADIAAAAAAAAAAAAAAIABvgEAAGNvbm5lY3Rpb25zL2ZvbGxvd2Vyc19hbmRfZm9sbG93aW5nL2ZvbGxvd2luZy5qc29uUEsFBgAAAAADAAMAJAEAAHsCAAAAAA==',
  ),
  c => c.charCodeAt(0),
);

test('the ZIP is read as it comes: every followers file, newest first, and not who the account follows', async () => {
  const followers = await readFollowers([new File([ZIP], 'instagram-export.zip')]);
  assert.deepEqual(followers, [
    { username: 'mina', followed_at: '2025-12-25T13:16:41.000Z', link: 'https://www.instagram.com/mina/' },
    { username: 'asha.k', followed_at: '2025-12-15T09:41:05.000Z', link: 'https://www.instagram.com/asha.k/' },
    { username: 'ravi_9', followed_at: '2023-11-14T22:13:20.000Z', link: 'https://www.instagram.com/ravi_9/' },
  ]);
});

test('JSON files are joined, in both layouts, with each account once', async () => {
  const one = new File([JSON.stringify([entry('a', 1), entry('b', 2)])], 'followers_1.json');
  const two = new File(
    [JSON.stringify({ relationships_followers: [entry('b', 2), { title: 'c', string_list_data: [] }] })],
    'followers_2 (1).json',
  );
  assert.deepEqual(await names(one, two), ['b', 'a', 'c']);
});

test('the HTML version is read too, and other links in it are not accounts', async () => {
  const html = `<html><a href="https://help.instagram.com/x">Help</a>
    <div><div><a target="_blank" href="https://www.instagram.com/asha.k">asha.k</a></div><div>Dec 15, 2026 9:41 am</div></div>
    <div><div><a target="_blank" href="https://www.instagram.com/_u/ravi_9">ravi_9</a></div><div>no date</div></div></html>`;
  const followers = await readFollowers([new File([html], 'followers_1.html')]);
  assert.deepEqual(
    followers.map(f => [f.username, !!f.followed_at]),
    [
      ['asha.k', true],
      ['ravi_9', false],
    ],
  );
});

test('a wrong or damaged file is said to be one, and an account without followers is an empty list', async () => {
  await assert.rejects(names(new File(['[]'], 'following.json')), /no followers list/);
  await assert.rejects(names(new File(['x'], 'photo.jpg')), /no followers list/);
  await assert.rejects(names(new File(['{"a":'], 'followers_1.json')), /cannot be read/);
  await assert.rejects(names(new File(['{"a":1}'], 'followers_1.json')), /cannot be read/);
  await assert.rejects(names(new File(['not a zip'], 'export.zip')), /cannot be read/);
  await assert.rejects(names(new File([ZIP.slice(0, 400)], 'export.zip')), /cannot be read/);
  assert.deepEqual(await names(new File(['[]'], 'followers_1.json')), []);
});
