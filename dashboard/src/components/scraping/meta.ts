import type { FacebookAd } from '../../types/meta.ts';
import { escapeCsvCell } from '../../utils/csv.ts';

export const number = (n: number | null) => (n === null ? '?' : n.toLocaleString());
export const day = (d: string | null) => (d ? new Date(d).toLocaleDateString() : '');

/**
 * Meta's own Ad Library, open at the ads now running in India: with a Page's number only that Page's ads, with a name
 * the ads with exactly that name in them.
 */
export function adLibraryUrl(text: string): string {
  const typed = text.trim();
  const link = /^(?:https?:\/\/)?(?:[\w-]+\.)?(?:facebook|fb)\.com\/([^?#]*)(?:\?([^#]*))?/i.exec(typed);
  let name = typed.replace(/^@/, '');
  if (link) {
    const parts = link[1].split('/').filter(Boolean);
    name = (/^(pages|p)$/i.test(parts[0]) ? parts.at(-1) : parts[0]) ?? '';
    if (name === 'profile.php') name = new URLSearchParams(link[2]).get('id') ?? '';
  }
  // A Page without a name of its own is "Its-Title-1234567890".
  const page = /(?:^|-)(\d{6,})$/.exec(name)?.[1];
  const query = new URLSearchParams({ active_status: 'active', ad_type: 'all', country: 'IN' });
  query.set('search_type', page ? 'page' : 'keyword_exact_phrase');
  if (page) query.set('view_all_page_id', page);
  else query.set('q', `"${name.replace(/"/g, '')}"`);
  return `https://www.facebook.com/ads/library/?${query}`;
}

/** Each ad in the Ad Library starts with this line; the split leaves its number first in each part. */
const AD_START = /Library ID:?\s*(?=\d{6})/;
/** Lines of the page around an ad, not of the ad. */
const PAGE_LINE = /^(Active|Inactive|Open Dropdown|See (ad|summary) details|Sponsored|\d+:\d\d( ?\/ ?\d+:\d\d)?)$/;
const PAGE_END = /^(System status|About ads and data use|Ad Library API)$/;

/** The pictures and videos of each ad, by its number, from the HTML a browser puts on the clipboard next to the text. */
function mediaById(html: string) {
  // Without the other tags, so that "Library ID: " and its number stand together.
  const parts = html
    .replace(/<(?!(?:img|video)\b)[^>]*>/gi, '')
    .split(AD_START)
    .slice(1);
  const address = (tag: string, name: string) =>
    new RegExp(`\\s${name}="(https://[^"]+)"`, 'i').exec(tag)?.[1].replaceAll('&amp;', '&') ?? null;
  return new Map(
    parts.map(part => {
      const all = [...part.matchAll(/<(img|video)\b[^>]*>/gi)]
        .map(([tag, kind]) =>
          kind.toLowerCase() === 'video'
            ? { picture: address(tag, 'poster'), video: address(tag, 'src') }
            : { picture: address(tag, 'src'), video: null },
        )
        // Uploaded pictures only: Meta's icons and emoji come from other addresses.
        .filter(m => m.video || /^https:\/\/[^/]+\.fbcdn\.net\/v\//.test(m.picture ?? ''));
      const small = all.find(m => /s60x60/.test(m.picture ?? ''));
      return [/^\d+/.exec(part)?.[0], { small, main: all.find(m => m !== small) }] as const;
    }),
  );
}

/** Ads from Meta's Ad Library page in English, copied by hand: its text, and its HTML for the pictures. */
export function pastedAds(text: string, html = ''): FacebookAd[] {
  const media = mediaById(html);
  return text
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
    .split(AD_START)
    .slice(1)
    .map(part => {
      const id = /^\d+/.exec(part)?.[0] ?? '';
      const lines = part.split(/\r?\n/).map(line => line.trim());
      const by = lines.indexOf('Sponsored');
      const end = lines.findIndex((line, i) => i > by && PAGE_END.test(line));
      const about = lines.slice(0, by < 0 ? undefined : by).join('\n');
      const date = /Started running on (\d{1,2} \p{L}+ \d{4}|\p{L}+ \d{1,2}, \d{4})/u.exec(about)?.[1];
      const started = Date.parse(`${date} UTC`);
      const found = media.get(id);
      const words = by < 0 ? [] : lines.slice(by + 1, end < 0 ? undefined : end);
      return {
        id,
        account: lines.slice(0, Math.max(by, 0)).filter(Boolean).at(-1) ?? '',
        account_id: '',
        account_link: null,
        account_picture: found?.small?.picture ?? null,
        partner: null,
        started_at: Number.isNaN(started) ? null : new Date(started).toISOString().slice(0, 10),
        platforms: '',
        copies: Number(/(\d+) ads use this creative/.exec(about)?.[1] ?? 1),
        title: null,
        text: words.filter(line => line && !PAGE_LINE.test(line)).join('\n') || null,
        button: null,
        goes_to: null,
        picture: found?.main?.picture ?? null,
        video: found?.main?.video ?? null,
        link: `https://www.facebook.com/ads/library/?id=${id}`,
      };
    });
}

/** Rows as a CSV, with the first row's names as the header. */
export function rowsCsv(rows: object[]): string {
  const names = Object.keys(rows[0] ?? {});
  const lines = rows.map(row => names.map(name => (row as Record<string, unknown>)[name]));
  return [names, ...lines].map(cells => cells.map(escapeCsvCell).join(',')).join('\r\n');
}
