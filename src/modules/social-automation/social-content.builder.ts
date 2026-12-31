/**
 * Pure helpers for the content planner and caption tools: festivals, hashtag and caption limits, JSON
 * parsing of AI answers, and the creative template. No I/O, so each is tested directly.
 */

export type ContentLanguage = 'gu' | 'gu-latn' | 'hi' | 'en';
export type ContentProductType = 'FEED' | 'REELS' | 'STORY';

/** Per-account brand profile the planner and caption tools write from. */
export interface ContentProfile {
  businessInfo?: string;
  goals?: string;
  audience?: string;
  /** e.g. "warm, simple, family-friendly". */
  brandVoice?: string;
  language?: ContentLanguage;
  /** Extra dated days, one per line "YYYY-MM-DD Name"; lunar festivals change every year so they go here. */
  festivals?: string;
  /** Brand colour for creatives, #rrggbb. */
  brandColor?: string;
  /** Instagram usernames of competitors (Business/Creator accounts) to benchmark through Business Discovery. */
  competitors?: string[];
}

export interface PlanItem {
  date: string;
  time: string;
  productType: ContentProductType;
  topic: string;
  idea: string;
  festival: string | null;
}

export const INSTAGRAM_CAPTION_LIMIT = 2200;
export const MIN_HASHTAGS = 5;
export const MAX_HASHTAGS = 15;

export const LANGUAGE_RULES: Record<ContentLanguage, string> = {
  gu: 'Write in Gujarati script.',
  'gu-latn': 'Write in Gujarati using English (Latin) letters, the way people type Gujarati on WhatsApp.',
  hi: 'Write in Hindi (Devanagari script).',
  en: 'Write in simple English.',
};

/**
 * Days with a fixed or rule-based date. Lunar festivals (Diwali, Holi, Navratri, Eid...) move every year
 * and published lists disagree, so they are never guessed here: the agency adds them per client.
 */
export function fixedDays(year: number): { date: string; name: string }[] {
  const nthSunday = (month: number, n: number) => {
    const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    return 1 + ((7 - first) % 7) + (n - 1) * 7;
  };
  const d = (m: number, day: number) => `${year}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return [
    { date: d(1, 1), name: 'New Year' },
    { date: d(1, 14), name: 'Uttarayan / Makar Sankranti' },
    { date: d(1, 26), name: 'Republic Day' },
    { date: d(2, 14), name: "Valentine's Day" },
    { date: d(3, 8), name: "International Women's Day" },
    { date: d(5, 1), name: 'Gujarat Day / Maharashtra Day' },
    { date: d(5, nthSunday(5, 2)), name: "Mother's Day" },
    { date: d(6, 21), name: 'International Yoga Day' },
    { date: d(6, nthSunday(6, 3)), name: "Father's Day" },
    { date: d(8, nthSunday(8, 1)), name: 'Friendship Day' },
    { date: d(8, 15), name: 'Independence Day' },
    { date: d(9, 5), name: "Teachers' Day" },
    { date: d(10, 2), name: 'Gandhi Jayanti' },
    { date: d(11, 14), name: "Children's Day" },
    { date: d(12, 25), name: 'Christmas' },
    { date: d(12, 31), name: "New Year's Eve" },
  ];
}

/** Fixed days plus the profile's own "YYYY-MM-DD Name" lines that fall in the month (YYYY-MM). */
export function festivalsIn(month: string, extra = ''): { date: string; name: string }[] {
  const custom = extra
    .split(/\r?\n/)
    .map(line => line.trim().match(/^(\d{4}-\d{2}-\d{2})\s+(.{1,80})$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map(m => ({ date: m[1], name: m[2].trim() }));
  return [...fixedDays(Number(month.slice(0, 4))), ...custom]
    .filter(f => f.date.startsWith(month))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Clean, unique hashtags (letters, digits, underscore), at most MAX_HASHTAGS. */
export function cleanHashtags(tags: unknown): string[] {
  const list = Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(/[\s,]+/) : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    // \p{L}\p{M}: Gujarati and Hindi hashtags keep their vowel signs.
    const tag = String(raw)
      .replace(/^#+/, '')
      .replace(/[^\p{L}\p{M}\p{N}_]/gu, '');
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(`#${tag}`);
    if (out.length === MAX_HASHTAGS) break;
  }
  return out;
}

/** Caption + CTA + hashtags as posted, cut so the whole thing fits Instagram's 2,200 characters. */
export function assembleCaption(caption: string, cta: string, hashtags: string[]): string {
  const tail = [cta.trim(), hashtags.join(' ')].filter(Boolean).join('\n\n');
  const room = INSTAGRAM_CAPTION_LIMIT - (tail ? tail.length + 2 : 0);
  const body =
    caption.trim().length > room
      ? `${caption
          .trim()
          .slice(0, Math.max(0, room - 1))
          .trimEnd()}…`
      : caption.trim();
  return [body, tail].filter(Boolean).join('\n\n');
}

/** Notes shown with a caption: paid-partnership label for sponsored posts, rights for music and images. */
export function complianceNotes(topic: string, productType: ContentProductType = 'FEED'): string[] {
  const notes: string[] = [];
  if (
    /\b(collab|collaboration|sponsor(ed|ship)?|influencer|paid partnership|brand deal|gifted|#ad|ambassador)\b/i.test(
      topic,
    )
  ) {
    notes.push(
      'Sponsored or influencer post: turn on the "Paid partnership" label in Instagram and tag the brand partner.',
    );
  }
  if (productType === 'REELS') {
    notes.push("Use only music you have rights to: add it from Instagram's own audio library in the app.");
  }
  return notes;
}

/**
 * Keeps only plan items that are usable: a date inside the month, a known type, and a festival only if
 * it is on that day in our list, so the AI can't invent a festival or move one.
 */
export function cleanPlan(raw: unknown, month: string, festivals: { date: string; name: string }[]): PlanItem[] {
  const list = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  return list
    .map(r => {
      const date = str(r.date, 10);
      const type = str(r.productType, 10).toUpperCase();
      const festival = str(r.festival, 80);
      const known = festivals.find(f => f.date === date && festival && f.name.toLowerCase() === festival.toLowerCase());
      return {
        date,
        time: /^\d{2}:\d{2}$/.test(str(r.time, 5)) ? str(r.time, 5) : '19:00',
        productType: (['FEED', 'REELS', 'STORY'].includes(type) ? type : 'FEED') as ContentProductType,
        topic: str(r.topic, 200),
        idea: str(r.idea, 600),
        festival: known ? known.name : null,
      };
    })
    .filter(i => /^\d{4}-\d{2}-\d{2}$/.test(i.date) && i.date.startsWith(month) && i.topic)
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const CREATIVE_SIZE = { square: [1080, 1080], portrait: [1080, 1350], story: [1080, 1920] } as const;
export type CreativeShape = keyof typeof CREATIVE_SIZE;

/**
 * Brand template: the client's own photo full-bleed, a dark fade for legibility, headline and subline,
 * the client's logo in the corner and a bar in the brand colour. Images are data: URLs only.
 */
export function creativeHtml(o: {
  photo: string;
  logo?: string;
  headline: string;
  subline?: string;
  brandColor?: string;
  shape: CreativeShape;
}): string {
  const [w, h] = CREATIVE_SIZE[o.shape];
  const color = /^#[0-9a-f]{6}$/i.test(o.brandColor ?? '') ? o.brandColor! : '#111827';
  const img = (src: string) => (/^data:image\/(png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(src) ? src : '');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
*{margin:0;box-sizing:border-box}body{width:${w}px;height:${h}px;position:relative;overflow:hidden;font-family:'Noto Sans','Noto Sans Gujarati','Noto Sans Devanagari',Arial,sans-serif}
.photo{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.fade{position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,0) 45%,rgba(0,0,0,.75) 100%)}
.text{position:absolute;left:72px;right:72px;bottom:${o.shape === 'story' ? 260 : 120}px;color:#fff}
h1{font-size:${o.headline.length > 40 ? 64 : 84}px;line-height:1.1;font-weight:800}
p{font-size:40px;margin-top:20px;opacity:.95}
.logo{position:absolute;top:56px;right:56px;max-width:220px;max-height:140px;object-fit:contain}
.bar{position:absolute;left:0;right:0;bottom:0;height:28px;background:${color}}
</style></head><body>
<img class="photo" src="${img(o.photo)}" alt="">
<div class="fade"></div>
${o.logo && img(o.logo) ? `<img class="logo" src="${img(o.logo)}" alt="">` : ''}
<div class="text"><h1>${esc(o.headline)}</h1>${o.subline ? `<p>${esc(o.subline)}</p>` : ''}</div>
<div class="bar"></div>
</body></html>`;
}
