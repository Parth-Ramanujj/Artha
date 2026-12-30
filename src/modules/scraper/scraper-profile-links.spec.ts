import { linkKind, onPlatform, parseLine, SHARED_SITES } from './scraper-profile-links';

const UC = 'UCabcdefghijklmnopqrstuv';

describe('linkKind', () => {
  it.each([
    ['https://www.instagram.com/Ravi.Insure/', 'instagram', 'ravi.insure', 'https://www.instagram.com/ravi.insure/'],
    ['instagram.com/ravi/reels/', 'instagram', 'ravi', 'https://www.instagram.com/ravi/'],
    ['https://www.instagram.com/sharekhan?igsh=abc', 'instagram', 'sharekhan', 'https://www.instagram.com/sharekhan/'],
    [
      'https://m.facebook.com/padosi.agent/posts/123',
      'facebook',
      'padosi.agent',
      'https://www.facebook.com/padosi.agent',
    ],
    [
      'https://www.facebook.com/profile.php?id=61550000000001',
      'facebook',
      '61550000000001',
      'https://www.facebook.com/61550000000001',
    ],
    [
      'https://www.facebook.com/people/Ravi-Insurance/100090000000001/',
      'facebook',
      '100090000000001',
      'https://www.facebook.com/100090000000001',
    ],
    ['https://m.me/padosi.agent', 'facebook', 'padosi.agent', 'https://www.facebook.com/padosi.agent'],
    ['https://www.youtube.com/@RaviTalks', 'youtube', '@ravitalks', 'https://www.youtube.com/@ravitalks'],
    [`https://www.youtube.com/channel/${UC}/videos`, 'youtube', UC, `https://www.youtube.com/channel/${UC}`],
    ['https://youtube.com/c/RaviTalks', 'youtube', 'c/RaviTalks', 'https://www.youtube.com/c/RaviTalks'],
    ['https://twitter.com/Ravi_In', 'x', 'ravi_in', 'https://x.com/ravi_in'],
    ['https://mobile.twitter.com/sharekhan', 'x', 'sharekhan', 'https://x.com/sharekhan'],
    ['https://t.me/ravi_channel', 'telegram', 'ravi_channel', 'https://t.me/ravi_channel'],
    ['https://t.me/s/Ravi_Channel/41', 'telegram', 'ravi_channel', 'https://t.me/ravi_channel'],
    ['https://www.threads.net/@ravi.in', 'threads', 'ravi.in', 'https://www.threads.com/@ravi.in'],
    [
      'https://in.linkedin.com/company/Ravi-Insurance/',
      'linkedin',
      'company/ravi-insurance',
      'https://www.linkedin.com/company/ravi-insurance',
    ],
    ['https://wa.me/919876543210?text=Hi', 'whatsapp', '919876543210', 'https://wa.me/919876543210'],
    [
      'https://api.whatsapp.com/send?phone=919876543210&text=Hello',
      'whatsapp',
      '919876543210',
      'https://wa.me/919876543210',
    ],
    [
      'https://whatsapp.com/channel/0029VaAbc',
      'whatsapp',
      'channel/0029VaAbc',
      'https://whatsapp.com/channel/0029VaAbc',
    ],
    ['https://g.page/ravi-insurance', 'google_maps', 'ravi-insurance', 'https://g.page/ravi-insurance'],
    ['https://maps.app.goo.gl/AbC123xyz', 'google_maps', 'AbC123xyz', 'https://maps.app.goo.gl/AbC123xyz'],
    [
      'https://www.google.com/maps/place/Ravi+Insurance/@23.0,72.5,17z',
      'google_maps',
      'Ravi Insurance',
      'https://www.google.com/maps/place/Ravi+Insurance/@23.0,72.5,17z',
    ],
    [
      'https://www.google.com/maps?cid=1234567890',
      'google_maps',
      'cid:1234567890',
      'https://www.google.com/maps?cid=1234567890',
    ],
  ])('reads the account in %s', (raw, platform, handle, url) => {
    expect(linkKind(raw)).toEqual({
      kind: 'account',
      platform,
      handle,
      url,
      key: `${platform}:${handle.toLowerCase()}`,
    });
    expect(onPlatform(raw)).toBe(true);
  });

  it.each([
    'https://www.instagram.com/p/Cabc123/',
    'https://www.instagram.com/explore/tags/insurance/',
    'https://www.instagram.com/ravi/p/Cabc123/',
    'https://www.facebook.com/sharer/sharer.php?u=https%3A%2F%2Fravi.in',
    'https://www.facebook.com/photo.php?fbid=1',
    'https://www.facebook.com/groups/123',
    'https://www.youtube.com/watch?v=abc',
    'https://www.youtube.com/playlist?list=PL1',
    'https://youtu.be/abc',
    'https://x.com/ravi_in/status/1234567890',
    'https://twitter.com/intent/tweet?text=hi',
    'https://x.com/share?url=https%3A%2F%2Fravi.in',
    'https://t.me/+AbCdEf123',
    'https://t.me/share/url?url=https%3A%2F%2Fravi.in',
    'https://www.threads.net/@ravi.in/post/Cabc',
    'https://www.linkedin.com/feed/',
    'https://www.linkedin.com/shareArticle?mini=true&url=https%3A%2F%2Fravi.in',
    'https://chat.whatsapp.com/AbCdEf',
    'https://wa.me/?text=share',
    'https://www.google.com/maps',
  ])('finds no account in %s, and still knows the platform', raw => {
    expect(linkKind(raw)).toBeNull();
    expect(onPlatform(raw)).toBe(true);
  });

  it.each([
    ['https://linktr.ee/Ravi', 'hub', 'https://linktr.ee/Ravi', 'hub:linktr.ee/ravi'],
    [
      'https://sites.google.com/view/ravi-insurance/home',
      'hub',
      'https://sites.google.com/view/ravi-insurance/home',
      'hub:sites.google.com/view/ravi-insurance',
    ],
    ['www.ravi-insurance.in/contact-us', 'site', 'https://www.ravi-insurance.in/contact-us', 'site:ravi-insurance.in'],
    ['https://m.ravi-insurance.in/', 'site', 'https://m.ravi-insurance.in/', 'site:ravi-insurance.in'],
    [
      'https://sharekhan-advisors.in/share/plans',
      'site',
      'https://sharekhan-advisors.in/share/plans',
      'site:sharekhan-advisors.in',
    ],
    ['https://www.google.com/search?q=x', 'site', 'https://www.google.com/search?q=x', 'site:google.com'],
  ])('reads %s as a %s', (raw, kind, url, key) => {
    expect(linkKind(raw)).toEqual({ kind, url, key });
    expect(onPlatform(raw)).toBe(false);
  });

  it.each([
    '',
    'Ravi',
    '@ravi',
    'ravi@abc.in',
    'mailto:ravi@abc.in',
    'http://localhost:3000',
    'http://192.168.1.5/',
    'https://ravi.in/brochure.pdf',
    'https://linktr.ee/',
    'ftp://ravi.in/file',
  ])('finds no link in %j', raw => {
    expect(linkKind(raw)).toBeNull();
    expect(onPlatform(raw)).toBe(false);
  });

  it('cuts a key to the width of its column', () => {
    const link = linkKind(
      `https://${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.${'e'.repeat(60)}.in`,
    );
    expect(link?.key.length).toBeLessThanOrEqual(300);
  });
});

describe('parseLine', () => {
  it('parts links by spaces and commas, keeps each once, and names what is no link', () => {
    const { links, bad } = parseLine(
      'https://ravi.in, instagram.com/ravi https://www.instagram.com/Ravi/ ravi.in,www.kiran.in insurance',
    );
    expect(links.map(l => l.key)).toEqual(['site:ravi.in', 'instagram:ravi', 'site:kiran.in']);
    expect(bad).toEqual(['insurance']);
  });

  it('keeps a Google Maps address with commas in one piece', () => {
    const { links, bad } = parseLine('https://www.google.com/maps/place/Ravi+Insurance/@23.0,72.5,17z, ravi.in');
    expect(links.map(l => l.key)).toEqual(['google_maps:ravi insurance', 'site:ravi.in']);
    expect(bad).toEqual([]);
  });

  it('keeps the first ten links of a line', () => {
    const line = Array.from({ length: 12 }, (_, i) => `https://site${i}.in`).join(' ');
    expect(parseLine(line).links).toHaveLength(10);
  });
});

describe('SHARED_SITES', () => {
  it.each(['www.justdial.com', 'amazon.in', 'bit.ly', 'lnkd.in', 'docs.google.com'])('holds %s', host =>
    expect(SHARED_SITES.test(host)).toBe(true),
  );
  it.each(['ravi-insurance.in', 'googleplex.in', 'linktr.ee'])('does not hold %s', host =>
    expect(SHARED_SITES.test(host)).toBe(false),
  );
});
