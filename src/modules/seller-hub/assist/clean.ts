import type { ListingRules } from '../seller-rules';

const BULLET_MAX = 200;
const KEYWORD_MAX = 40;
const KEYWORDS_MIN = 5;
const KEYWORDS_MAX = 15;
const ATTRIBUTES_MAX = 15;
/** What the catalog can hold: a marketplace may allow more. Bullets are stored with "|", keywords with commas. */
const CATALOG = { title: 200, description: 2000, bullets: 1500, keywords: 500 };

export interface ListingDraft {
  title: string;
  bullets: string[];
  description: string;
  keywords: string[];
  /** A suggestion; the seller checks it before using it. */
  hsn: { code: string; verify: true } | null;
  /** What this kind of product usually needs; null: the product does not say it. */
  attributes: Array<{ name: string; value: string | null }>;
  /** Words the marketplace does not allow, found in the draft. */
  bannedWords: string[];
  warnings: string[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Plain text: marketplaces show HTML and markdown as they are. Hindi and Gujarati digits become 0-9. */
export function plainText(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value)
    .slice(0, 10_000)
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/gi, (_, name: string) => ENTITIES[name.toLowerCase()])
    .replace(/&#(\d{1,4});/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/<\s*(?:br|\/p|\/li|\/div|\/h\d)\b[^>]*>/gi, '\n')
    .replace(/<\/?[a-z!][^>]*>/gi, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]*(?:#{1,6}|[-*•>]|\d{1,2}[.)])[ \t]+/gm, '')
    .replace(/(\*\*|__|`+)(.+?)\1/g, '$2')
    .replace(/(^|\s)[*_](\S(?:[^*_\n]*\S)?)[*_](?=\s|[.,;:!?]|$)/gm, '$1$2')
    .replace(/[०-९]/g, d => String(d.charCodeAt(0) - 0x966))
    .replace(/[૦-૯]/g, d => String(d.charCodeAt(0) - 0xae6))
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const oneLine = (value: unknown): string => plainText(value).replace(/\s+/g, ' ');
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** At most `max` characters, ending after a whole word. */
export function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const words = text.slice(0, max + 1).replace(/\s+\S*$/, '');
  return (words.length <= max ? words : text.slice(0, max).replace(/[\ud800-\udbff]$/, '')).replace(/[\s,;:|–-]+$/, '');
}

/** The words of the marketplace's list that are in the text: whole words, in any case. Listings are checked with it too. */
export function findBannedWords(text: string, words: string[]): string[] {
  return words.filter(word => {
    const escaped = word
      .trim()
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\s+/g, '\\s+');
    // \b does not know Hindi and Gujarati letters, so the edges are written out.
    return !!escaped && new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`, 'iu').test(text);
  });
}

/** "1,000" is one number and "28,30,32" can be three, so both readings are looked up. */
const numbersIn = (text: string): string[] => text.match(/\d+(?:,\d+)*(?:\.\d+)?/g) ?? [];

/**
 * Whatever a model answered, made to fit the marketplace. `facts` is everything the model was told about the
 * product: a number that is not in it was made up. Throws when there is no title.
 */
export function cleanDraft(
  answer: unknown,
  rules: Pick<ListingRules, 'titleMax' | 'descriptionMax' | 'bulletsMax' | 'bannedWords'>,
  product: { brand: string | null; facts: string },
): ListingDraft {
  const raw = (answer && typeof answer === 'object' ? answer : {}) as Record<string, unknown>;
  const warnings: string[] = [];

  const longTitle = oneLine(raw.title);
  if (!longTitle) throw new Error('its answer had no title');
  const title = cutAtWord(longTitle, Math.min(rules.titleMax, CATALOG.title));
  if (title !== longTitle) warnings.push(`The title was too long and was cut to ${title.length} characters.`);

  // "|" separates the bullets in the catalog.
  const longBullets = list(raw.bullets)
    .map(b => oneLine(b).replace(/\s*\|\s*/g, ', '))
    .filter(Boolean);
  const bullets = longBullets.slice(0, rules.bulletsMax).map(b => cutAtWord(b, BULLET_MAX));
  while (bullets.join('|').length > CATALOG.bullets) bullets.pop();
  if (bullets.some((b, i) => b !== longBullets[i]))
    warnings.push(`Bullet points over ${BULLET_MAX} characters were cut. Read them again.`);
  if (bullets.length < longBullets.length)
    warnings.push(`Only ${bullets.length} of ${longBullets.length} bullet points were kept.`);

  const longDescription = plainText(raw.description);
  const description = cutAtWord(longDescription, Math.min(rules.descriptionMax, CATALOG.description));
  if (description !== longDescription)
    warnings.push(`The description was too long and was cut to ${description.length} characters.`);

  const keywords: string[] = [];
  // A comma separates the keywords in the catalog.
  const words = (Array.isArray(raw.keywords) ? raw.keywords : [raw.keywords]).flatMap(k => oneLine(k).split(','));
  for (const word of words) {
    const keyword = word.trim().toLowerCase();
    if (!keyword || keyword.length > KEYWORD_MAX || keywords.includes(keyword)) continue;
    if (keywords.length < KEYWORDS_MAX && [...keywords, keyword].join(', ').length <= CATALOG.keywords)
      keywords.push(keyword);
  }
  if (keywords.length < KEYWORDS_MIN) warnings.push(`Only ${keywords.length} keywords. Add some, 5 to 15 is good.`);

  const code = oneLine(raw.hsn).replace(/[.\s]/g, '');
  const hsn = /^\d{4,8}$/.test(code) ? { code, verify: true as const } : null;
  if (hsn) warnings.push(`Check the HSN code ${code} before you use it. A wrong code means the wrong GST.`);

  const attributes = list(raw.attributes)
    .map(a => (a && typeof a === 'object' ? a : {}) as { name?: unknown; value?: unknown })
    .map(a => ({ name: cutAtWord(oneLine(a.name), 60), value: cutAtWord(oneLine(a.value), 200) || null }))
    .filter(a => a.name)
    .slice(0, ATTRIBUTES_MAX);

  const text = [title, ...bullets, description].join('\n');
  // Joined with a sign, so that the end of one part and the start of the next do not make a phrase.
  const parts = [title, ...bullets, description, ...keywords].join(' | ').replace(/\s+/g, ' ');
  const bannedWords = findBannedWords(parts, rules.bannedWords);
  if (bannedWords.length) warnings.push(`This marketplace does not allow: ${bannedWords.join(', ')}.`);

  const known = new Set(numbersIn(plainText(product.facts)).flatMap(n => [n.replaceAll(',', ''), ...n.split(',')]));
  const values = attributes.map(a => a.value ?? '').join('\n');
  const made = [...new Set(numbersIn(`${text}\n${values}`))].filter(
    n => !known.has(n.replaceAll(',', '')) && !n.split(',').every(part => known.has(part)),
  );
  if (made.length) warnings.push(`Not in your product details: ${made.join(', ')}. Check these numbers.`);
  if (product.brand && !text.toLowerCase().includes(product.brand.toLowerCase()))
    warnings.push(`The brand ${product.brand} is not in the draft as you write it.`);

  return { title, bullets, description, keywords, hsn, attributes, bannedWords, warnings };
}
