import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adLibraryUrl, day, number, pastedAds, rowsCsv } from './meta.ts';

test('a CSV has a header, quotes what needs it and never starts a formula', () => {
  const csv = rowsCsv([
    { text: 'one\ntwo, "three"', likes: 0 },
    { text: '=1+1', likes: null },
  ]);
  const [header, ...rest] = csv.split('\r\n');
  assert.equal(header, 'text,likes');
  assert.equal(rest[0], '"one\ntwo, ""three""",0');
  assert.ok(!rest[1].startsWith('='), rest[1]);
  assert.equal(rowsCsv([]), '');
});

test('the Ad Library opens at one Page when its number is known, and at the name otherwise', () => {
  const asked = (text: string) => {
    const url = new URL(adLibraryUrl(text));
    assert.equal(url.origin + url.pathname, 'https://www.facebook.com/ads/library/');
    assert.equal(url.searchParams.get('country'), 'IN');
    return url.searchParams.get('view_all_page_id') ?? url.searchParams.get('q');
  };
  assert.equal(asked('20531316728'), '20531316728');
  assert.equal(asked('https://www.facebook.com/profile.php?id=61550000000001&sk=about'), '61550000000001');
  assert.equal(asked('https://www.facebook.com/p/Padosi-Agent-61550000000001/'), '61550000000001');
  assert.equal(asked('https://www.facebook.com/policybazaar/posts/123456789'), '"policybazaar"');
  assert.equal(asked(' @Policybazaar '), '"Policybazaar"');
  assert.equal(asked('LIC "of" India & more'), '"LIC of India & more"');
});

const COPIED = `Ad Library
~980 results
Active
Library ID: 1005024359322394
Started running on 16 Nov 2026
Platforms
\u200b
5 ads use this creative and text
See summary details
Policybazaar
Sponsored
Were you born between 1975 and 1995?
Term plan from 494 a month.
POLICYBAZAAR.COM
Get quote
Active
Library ID: 4496174953963583
Started running on Sep 3, 2026 · Total active time 12 hrs
Platforms
See ad details
myview.7 with Term Life Insurance
Sponsored
0:00 / 0:15
Watch this
System status
Privacy`;

test('ads copied by hand from the Ad Library become a list', () => {
  const [first, second, ...others] = pastedAds(COPIED);
  assert.equal(others.length, 0);
  assert.deepEqual(
    [first.id, first.account, first.started_at, first.copies, first.text],
    [
      '1005024359322394',
      'Policybazaar',
      '2026-11-16',
      5,
      'Were you born between 1975 and 1995?\nTerm plan from 494 a month.\nPOLICYBAZAAR.COM\nGet quote',
    ],
  );
  assert.equal(first.link, 'https://www.facebook.com/ads/library/?id=1005024359322394');
  assert.deepEqual(
    [second.account, second.started_at, second.copies, second.text],
    ['myview.7 with Term Life Insurance', '2026-09-03', 1, 'Watch this'],
  );
  assert.equal(first.picture, null);
  assert.deepEqual(pastedAds('something else, Library ID: none'), []);
});

test('the pictures and videos of copied ads come from the copied HTML, each to its own ad', () => {
  const cdn = 'https://scontent.xx.fbcdn.net/v/t39';
  const html = `<div><img src="https://static.xx.fbcdn.net/rsrc.php/logo.png"></div>
    <span>Library ID: 1005024359322394</span><img alt="" src="https://static.xx.fbcdn.net/images/emoji.php/1.png">
    <a><img src="${cdn}/a.jpg?stp=dst-jpg_s60x60_tt6&amp;x=1"></a>Sponsored<img class="x" src="${cdn}/ad.jpg?stp=s600x600&amp;y=2">
    <span>Library ID: </span><span>4496174953963583</span><img src="javascript:alert(1)">
    <video poster="${cdn}/still.jpg" src="https://video.xx.fbcdn.net/v/clip.mp4?a=1&amp;b=2"></video>`;
  const [first, second] = pastedAds(COPIED, html);
  assert.equal(first.account_picture, `${cdn}/a.jpg?stp=dst-jpg_s60x60_tt6&x=1`);
  assert.equal(first.picture, `${cdn}/ad.jpg?stp=s600x600&y=2`);
  assert.equal(first.video, null);
  assert.equal(second.account_picture, null);
  assert.equal(second.picture, `${cdn}/still.jpg`);
  assert.equal(second.video, 'https://video.xx.fbcdn.net/v/clip.mp4?a=1&b=2');
});

test('a number or date Meta did not give is not shown as zero', () => {
  assert.equal(number(null), '?');
  assert.equal(number(0), '0');
  assert.equal(day(null), '');
});
