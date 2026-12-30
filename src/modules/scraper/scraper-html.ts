import * as cheerio from 'cheerio';
import type { Cheerio, CheerioAPI } from 'cheerio';
import { hasChildren, isTag, isText } from 'domhandler';
import type { AnyNode, Element, ParentNode } from 'domhandler';
import { findContacts } from '../sales-agent/web-search';
import { findSimilar, fingerprint, Fingerprint, relocate } from './scraper-adaptive';
import { normalizeUrl, urlKey } from './scraper-urls';

/** Pure page reading: clean HTML, markdown, links, contacts, structured data and picked fields. No network. */

export type PageProblem = 'blocked' | 'javascript' | 'empty' | 'gone' | 'error' | 'not-html';

export interface FieldSpec {
  name: string;
  selector: string;
  /** Attribute to read (href, src, content…); the element's text when left out. */
  attr?: string;
  /** Every match instead of the first. */
  all?: boolean;
  /** The selector points at one example; return every element built like it. */
  similar?: boolean;
}

export type FieldIssue = 'not found' | 'empty' | 'still loading' | 'cut short';

/** What stands where a value will be until the page's scripts have run. */
export const NOT_READY =
  /^(?:(?:loading|please wait|fetching)[\s.…]*|\{\{.*\}\}|undefined|null|nan|\[object object\])$/i;

/** Values that may be right once a browser has run the page's scripts. One found by likeness counts: it may be another element. */
export function unreadFields(page: ScrapedPage): number {
  const late = Object.values(page.issues ?? {}).filter(issue => issue !== 'cut short');
  return late.length + (page.relocated?.length ?? 0);
}

/** The browser's reading of a page has text or links that its plain HTML does not. */
export function isFuller(browser: ScrapedPage, plain: ScrapedPage): boolean {
  const words = (page: ScrapedPage) => new Set(page.markdown.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
  const had = words(plain);
  const has = [...words(browser)];
  return (
    has.filter(word => !had.has(word)).length > has.length * 0.05 || browser.links.length > plain.links.length * 1.25
  );
}

export interface ParseOptions {
  /** Drop menus, footers, sidebars, pop-ups and ads (default true). */
  onlyMainContent?: boolean;
  /** Keep only these parts of the page (CSS selectors). */
  includeTags?: string[];
  /** Also remove these parts (CSS selectors). */
  excludeTags?: string[];
  includeHtml?: boolean;
  fields?: FieldSpec[];
  /** Fingerprints saved the last time each selector matched on this site, by selector. */
  fingerprints?: Record<string, Fingerprint>;
}

export interface PageLink {
  url: string;
  text: string;
}

export interface ScrapedPage {
  url: string;
  title: string;
  markdown: string;
  html?: string;
  metadata: Record<string, string>;
  links: PageLink[];
  images: string[];
  contacts: { emails: string[]; phones: string[]; socials: string[] };
  /** JSON-LD blocks (schema.org Product, LocalBusiness, Article…). */
  structured: unknown[];
  fields?: Record<string, string | string[] | null>;
  /** What is wrong with a picked value, by field name; only the fields that have something wrong. */
  issues?: Record<string, FieldIssue>;
  /** Fields whose selector no longer matched and were found again by likeness. */
  relocated?: string[];
  /** Fingerprints to save for next time, by selector. */
  fingerprints?: Record<string, Fingerprint>;
}

/** Firecrawl's "only main content" list: page furniture that is never the content. */
const FURNITURE = [
  'header',
  'footer',
  'nav',
  'aside',
  '.header',
  '.top',
  '.navbar',
  '#header',
  '.footer',
  '.bottom',
  '#footer',
  '.sidebar',
  '.side',
  '.aside',
  '#sidebar',
  '.modal',
  '.popup',
  '#modal',
  '.overlay',
  '.ad',
  '.ads',
  '.advert',
  '#ad',
  '.lang-selector',
  '.language',
  '#language-selector',
  '.social',
  '.social-media',
  '.social-links',
  '#social',
  '.menu',
  '.navigation',
  '#nav',
  '.breadcrumbs',
  '#breadcrumbs',
  '.share',
  '#share',
  '.widget',
  '#widget',
  '.cookie',
  '#cookie',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[role="complementary"]',
  '[role="dialog"][aria-hidden="true"]',
  '.sr-only[aria-hidden="true"]',
  '.modal-container',
  '.grecaptcha-badge',
  '[aria-label="Cookie consent" i]',
  '[class*="cookie-"]',
  '[id*="cookie"]',
  '.breadcrumb',
  '#table-of-contents',
  '.table-of-contents',
].join(',');
/** The cautious list, for pages where the full one would throw the content away (class names like ".top" misfire). */
const FURNITURE_SAFE =
  'header, footer, nav, aside, .ad, .ads, .advert, #ad, .cookie, #cookie, .grecaptcha-badge, [role="navigation"], [role="banner"], [role="contentinfo"]';
/** Never removed, whatever they are called or sit in. */
const KEEP = 'h1, main, article, #main, [data-cprole="mainContentContainer"]';
/** Heading permalink marks and "skip to content" links: noise in every markdown heading. */
const ANCHOR_NOISE =
  'a.headerlink, a.header-anchor, a.anchor, a.anchor-link, a.hash-link, a.skip-link, a[href="#content"], a[href="#main"]';
const MAIN = 'main, article, [role="main"], #main, #content, .main-content, .post-content, .entry-content';
const NEVER = 'script, style, noscript, template, svg, canvas, iframe, object, embed, link, meta, head';

/** Words a bot wall, captcha or "enable JavaScript" page shows instead of the content. */
const BLOCK_MARKERS =
  /just a moment\.\.\.|one moment,? please\.\.\.|checking your browser|verifying your browser|security checkpoint|human verification|robot challenge screen|sgcaptcha|please wait while (?:your request is being verified|we verify)|verify(ing)? (that )?you are (a )?human|cf-browser-verification|_cf_chl_opt|cType:\s*['"](?:non-interactive|managed|interactive)|attention required! \| cloudflare|ddos protection by|px-captcha|perimeterx|datadome|incapsula incident|access denied|pardon our interruption|unusual traffic|are you a robot|captcha-delivery|request unsuccessful|enable javascript and cookies to continue|bot detection/i;
const JS_MARKERS =
  /enable javascript|javascript is (required|disabled)|requires javascript|you need to enable javascript/i;
export const SOCIAL_HOSTS =
  /^(?:www\.|m\.)?(facebook\.com|instagram\.com|linkedin\.com|twitter\.com|x\.com|youtube\.com|youtu\.be|t\.me|wa\.me|api\.whatsapp\.com|tiktok\.com|pinterest\.com|threads\.net)$/i;
export const SHARE_LINK = /sharer|\/share|intent\/|shareArticle|\/dialog\/|pin\/create|[?&](u|url|text)=/i;

/** The page without its closed script, style… blocks. One pass, so a page of unclosed tags stays cheap. */
function dropHidden(html: string): string {
  const tags = [...html.matchAll(/<(\/?)(script|style|noscript|template|svg)(?:>|\b)/gi)];
  const closes = (m: RegExpExecArray) => m[1] === '/' && m[0].endsWith('>');
  const lastClose = new Map(tags.filter(closes).map(m => [m[2].toLowerCase(), m.index]));
  let out = '';
  let from = 0;
  let inside = '';
  for (const m of tags) {
    const tag = m[2].toLowerCase();
    if (inside) {
      if (tag !== inside || !closes(m)) continue;
      inside = '';
      from = m.index + m[0].length;
    } else if (!m[1] && (lastClose.get(tag) ?? -1) > m.index) {
      out += html.slice(from, m.index) + ' ';
      inside = tag;
    }
  }
  return out + html.slice(from);
}

export function visibleTextLength(html: string): number {
  return dropHidden(html)
    .replace(/<[^<>]+>/g, ' ')
    .replace(/&\w+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim().length;
}

/**
 * Why a fetched page is not good enough to keep, so the next engine is tried; null when it is fine.
 * A real article that only mentions a captcha is long, so the bot-wall words count only on a short page.
 */
export function pageProblem(status: number, content: string, isMarkdown = false): PageProblem | null {
  if (status === 404 || status === 410) return 'gone';
  if (status === 415) return 'not-html';
  const length = isMarkdown ? content.trim().length : visibleTextLength(content);
  const short = length < 1500;
  if ([401, 403, 407, 429, 503].includes(status)) return 'blocked';
  if (short && BLOCK_MARKERS.test(content.slice(0, 200_000))) return 'blocked';
  if (status >= 400) return 'error';
  if (isMarkdown) return length < 50 ? 'empty' : null;
  if (length < 200 && (JS_MARKERS.test(content) || /<script\b/i.test(content))) return 'javascript';
  return length < 20 ? 'empty' : null;
}

export const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const safely = <T>(fn: () => T, fallback: T): T => {
  try {
    return fn(); // a selector a person typed can be invalid CSS
  } catch {
    return fallback;
  }
};

/** The biggest candidate of a srcset, or the lazy-load attribute, or src. */
function imageSrc(el: Element, base: string): string {
  const a = el.attribs;
  const srcset = a.srcset || a['data-srcset'];
  let src = a.src || a['data-src'] || a['data-lazy-src'] || a['data-original'] || '';
  if (srcset) {
    const best = srcset
      .split(',')
      .map(part => part.trim().split(/\s+/))
      .map(([url, size]) => ({ url, n: parseFloat(size) || 1 }))
      .sort((x, y) => y.n - x.n)[0];
    if (best?.url && (!src || src.startsWith('data:'))) src = best.url;
  }
  return src && !src.startsWith('data:') ? normalizeUrl(src, base) : '';
}

const BLOCKS = new Set(
  'p div section article main header footer aside nav figure figcaption address details summary dl dt dd form fieldset'.split(
    ' ',
  ),
);

/**
 * The first element of this name inside `node`, in the page's order. For where `$(node).find(name)` is too slow:
 * find() compares the children of where it starts with each other, and one element can hold 100,000.
 */
function firstInside(node: ParentNode, name: string): Element | undefined {
  // A list of what is left to look at, not a call per level: a page can nest deeper than calls can.
  const left: AnyNode[] = [node];
  for (let at = left.pop(); at; at = left.pop()) {
    if (at !== node && isTag(at) && at.name === name) return at;
    if (hasChildren(at)) for (let i = at.children.length - 1; i >= 0; i--) left.push(at.children[i]);
  }
  return undefined;
}

/** HTML → markdown for the tags that carry meaning; everything else is just its text. */
export function toMarkdown($: CheerioAPI, root: AnyNode[], base: string): string {
  const inline = (nodes: AnyNode[]): string => clean(nodes.map(n => walk(n, 0)).join('')).replace(/\|/g, '\\|');
  const walk = (node: AnyNode, depth: number): string => {
    if (isText(node)) return node.data.replace(/\s+/g, ' ');
    if (!isTag(node)) return '';
    const el = node;
    const tag = el.name;
    const inner = () => el.children.map(c => walk(c, depth)).join('');
    if (/^h[1-6]$/.test(tag)) {
      const text = clean(inner());
      return text ? `\n\n${'#'.repeat(Number(tag[1]))} ${text}\n\n` : '';
    }
    if (BLOCKS.has(tag)) return `\n\n${inner()}\n\n`;
    switch (tag) {
      case 'br':
        return '\n';
      case 'hr':
        return '\n\n---\n\n';
      case 'strong':
      case 'b': {
        const text = clean(inner());
        return text ? `**${text}**` : '';
      }
      case 'em':
      case 'i': {
        const text = clean(inner());
        return text ? `*${text}*` : '';
      }
      case 'code':
        return `\`${$(el).text()}\``;
      case 'pre': {
        // A highlighted block holds an element per word.
        const named = firstInside(el, 'code')?.attribs.class ?? el.attribs.class ?? '';
        const lang = /language-([\w-]+)/.exec(named)?.[1] ?? '';
        return `\n\n\`\`\`${lang}\n${$(el).text().replace(/\n+$/, '')}\n\`\`\`\n\n`;
      }
      case 'a': {
        const text = clean(inner());
        const href = /^(javascript:|#)/i.test(el.attribs.href ?? '') ? '' : normalizeUrl(el.attribs.href ?? '', base);
        const other = /^(mailto:|tel:)/i.test(el.attribs.href ?? '') ? el.attribs.href : '';
        if (!text) return '';
        return href || other ? `[${text}](${href || other})` : text;
      }
      case 'img': {
        const src = imageSrc(el, base);
        return src ? `![${clean(el.attribs.alt)}](${src})` : '';
      }
      case 'ul':
      case 'ol': {
        const items = el.children.filter((c): c is Element => isTag(c) && c.name === 'li');
        const lines = items.map((li, i) => {
          const body = li.children
            .map(c => walk(c, depth + 1))
            .join('')
            .trim()
            .replace(/\n{2,}/g, '\n');
          return `${'  '.repeat(depth)}${tag === 'ol' ? `${i + 1}.` : '-'} ${body}`;
        });
        return `\n${depth ? '' : '\n'}${lines.join('\n')}\n${depth ? '' : '\n'}`;
      }
      case 'blockquote':
        return `\n\n${tidy(inner()).replace(/^(?=[\s\S])/gm, '> ')}\n\n`;
      case 'table': {
        const cells = $(el)
          .find('> tr, > thead > tr, > tbody > tr, > tfoot > tr')
          .toArray()
          .map(tr => $(tr).children('th, td').toArray());
        // A table holding tables is page layout: its cells are blocks, not one grid.
        if ($(el).find('table').length) {
          return cells
            .flat()
            .map(cell => `\n\n${cell.children.map(c => walk(c, depth)).join('')}\n\n`)
            .join('');
        }
        const rows = cells.map(r => r.map(cell => inline(cell.children))).filter(r => r.length);
        if (!rows.length) return '';
        const width = Math.max(...rows.map(r => r.length));
        const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
        return `\n\n${[line(rows[0]), line(Array<string>(width).fill('---')), ...rows.slice(1).map(line)].join('\n')}\n\n`;
      }
      default:
        return $(el).is(NEVER) ? '' : inner();
    }
  };
  return tidy(root.map(n => walk(n, 0)).join(''));
}

/** A line some tables show in place of rows. */
const NO_ROWS = /^(no|0) .*(records?|results?|entries|data|rows?|items?)\b.*$|^no data$/i;

export interface DataTable {
  /** Rows of one width; the first is the header, unless `headed` is false. */
  rows: string[][];
  /** Where each row links to, as written in the page. */
  links: string[];
  headed: boolean;
  /** Its place among the page's tables. */
  at: number;
}

/**
 * Every data table on the page as rows of one width, the first row being its header, biggest table first.
 * A table that contains another table is page layout and is skipped. A cell over several rows is repeated in
 * each, so the columns stay in line. `selector` keeps only tables that match it, hold it or sit inside it.
 */
export function dataTables($: CheerioAPI, selector?: string): DataTable[] {
  const all = $('table').toArray();
  const picked = (selector ? safely(() => $(selector).toArray().filter(isTag), null) : all) ?? [];
  const chosen = new Set<AnyNode>(picked);
  // What picked.closest('table') and picked.find('table') give. Not those calls: they compare the matches with
  // each other, which takes minutes for a selector that takes every cell of a long table.
  const around = (el: Element) => {
    let up: AnyNode | null = el;
    while (up && isTag(up) && up.name !== 'table') up = up.parent;
    return up && isTag(up) ? [up] : [];
  };
  // find() looks inside a <template> only when one of the chosen has no element above it; kept as it was.
  const templates = picked.some(el => !el.parent || !isTag(el.parent));
  const inside = (table: Element) => {
    for (let below: AnyNode = table, up = table.parent; up; below = up, up = up.parent) {
      if (!isTag(below) && !templates) return false;
      if (isTag(below) && chosen.has(up)) return true;
    }
    return false;
  };
  const tables = new Set([
    ...picked.filter(el => el.name === 'table'),
    ...picked.flatMap(around),
    ...all.filter(inside),
  ]);
  const out: DataTable[] = [];
  for (const table of tables) {
    if ($(table).find('table').length) continue;
    const rows: string[][] = [];
    const links: string[] = [];
    /** Cells still reaching down from an earlier row, by column. */
    const below = new Map<number, { text: string; left: number }>();
    for (const tr of $(table).find('> tr, > thead > tr, > tbody > tr, > tfoot > tr').toArray()) {
      const row: string[] = [];
      const fill = () => {
        for (let cell = below.get(row.length); cell; cell = below.get(row.length)) {
          if (--cell.left <= 0) below.delete(row.length);
          row.push(cell.text);
        }
      };
      const cells = $(tr).children('th, td').toArray();
      for (const cell of cells) {
        fill();
        const text = clean($(cell).text()).replaceAll('\0', '');
        const wide = Math.min(Number(cell.attribs.colspan) || 1, 100);
        const tall = Math.min(Number(cell.attribs.rowspan) || 1, 1000);
        for (let i = 0; i < wide; i++) {
          const value = i ? '' : text;
          if (tall > 1) below.set(row.length, { text: value, left: tall - 1 });
          row.push(value);
        }
      }
      fill();
      if (!row.some(Boolean) || (cells.length === 1 && NO_ROWS.test(row[0]))) continue;
      rows.push(row);
      links.push($(tr).find('a[href]:not([href^="#"], [href*=":"]:not([href^="http"]))').first().attr('href') ?? '');
    }
    if (!rows.length) continue;
    const headed =
      $(table).find('> thead th, > thead td, > tr:first-child > th, > tbody > tr:first-child > th').length > 1;
    rows[0] = rows[0].map(h => h.replace(/[\s▲▼△▽↑↓↕⇅]+$/, '')); // sort arrows
    const width = Math.max(...rows.map(r => r.length));
    out.push({
      rows: rows.map(r => [...r, ...Array<string>(width - r.length).fill('')]),
      links,
      headed,
      at: out.length,
    });
  }
  return out.sort((a, b) => b.rows.length - a.rows.length);
}

/** What a control to the next page says, surest first: where both are shown, "›" is the next page and "»" the last. */
export const NEXT_TEXTS = ['^(next( page)?|older( posts| entries)?|अगला|आगे)\\s*[›»>→]*$', '^[›>→]$', '^(»|>>)$'];
/** Only a button may say this: a "show more" link usually leads to something else. */
export const MORE_TEXT = '^((load|show|view|see) more\\b.{0,20}|more)$';
/** Arrows that turn pictures, not pages. */
export const NOT_PAGING = '[class*="carousel"], [class*="slider"], [class*="swiper"], [class*="slick"]';

export interface Paging {
  /** The address of the next page, when the page links to it. */
  next: string | null;
  /** The page has a Next or "Load more" button that only a browser can press. */
  button: boolean;
}
export interface TablePage extends Paging {
  tables: string[][][];
}

/** The data tables of one page of a list, and how to get to the next page. */
export function tablePage(html: string, url: string, selector?: string): TablePage {
  const $ = cheerio.load(html);
  return { tables: dataTables($, selector).map(t => t.rows), ...paging($, url) };
}

/** "1 2 3 4" without a Next: the link whose number comes after this page's own, among links that differ only in numbers. */
function nextNumber(controls: { href: string; says: string[] }[], url: string): string | undefined {
  const groups = new Map<string, Map<number, string>>();
  for (const { href, says } of controls) {
    if (!href || !/^\d{1,4}$/.test(says[0])) continue;
    const shape = href.replace(/\d+/g, '#');
    groups.set(shape, (groups.get(shape) ?? new Map<number, string>()).set(Number(says[0]), href));
  }
  for (const pages of groups.values()) {
    // The page being read is often shown without a link: then its number is the one missing between two others.
    const gap = [...pages.keys()].map(n => n + 1).find(n => !pages.has(n) && pages.has(n + 1));
    const here = [...pages].find(([, href]) => urlKey(href) === urlKey(url))?.[0] ?? gap ?? 1;
    // Two neighbours at least: a single number is a year, a count or a price.
    if (pages.size > 1 && [...pages.keys()].some(n => pages.has(n + 1))) return pages.get(here + 1);
  }
  return undefined;
}

export function paging($: CheerioAPI, url: string): Paging {
  const base = normalizeUrl($('base[href]').attr('href') ?? '', url) || url;
  const link = (el: Cheerio<Element>) => {
    const href = el.attr('href') ?? '';
    return /^(javascript:|#|$)/i.test(href) ? '' : normalizeUrl(href, base);
  };
  const controls = $('a, button, [role="button"], input[type="button"]')
    .toArray()
    .filter(el => !$(el).closest(NOT_PAGING).length)
    .map(el => ({
      href: el.name === 'a' ? link($(el)) : '',
      menu: $(el).closest('header, nav').length > 0,
      says: [$(el).text(), el.attribs.value, el.attribs['aria-label'], el.attribs.title].map(clean),
    }));
  const saying = (text: string) => controls.filter(c => c.says.some(s => new RegExp(text, 'i').test(s)));
  const next =
    link($<Element, string>('a[rel~="next"], link[rel~="next"]').first()) ||
    NEXT_TEXTS.flatMap(saying).find(c => c.href)?.href ||
    nextNumber(controls, url);
  return {
    next: next || null,
    // "More" in the page's head opens a menu.
    button: NEXT_TEXTS.flatMap(saying).some(c => !c.href) || saying(MORE_TEXT).some(c => !c.href && !c.menu),
  };
}

function tidy(markdown: string): string {
  return markdown
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+(?=\S)(?![-\d>|` ])/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function metadata($: CheerioAPI, url: string): Record<string, string> {
  const meta = (...names: string[]) => {
    for (const n of names) {
      const v = clean($(`meta[name="${n}"], meta[property="${n}"]`).first().attr('content'));
      if (v) return v;
    }
    return '';
  };
  const out: Record<string, string> = {
    title: clean($('title').first().text()) || meta('og:title', 'twitter:title') || clean($('h1').first().text()),
    description: meta('description', 'og:description', 'twitter:description'),
    language: clean($('html').attr('lang')),
    canonical: normalizeUrl($('link[rel="canonical"]').attr('href') ?? '', url),
    siteName: meta('og:site_name', 'application-name'),
    image: normalizeUrl(meta('og:image', 'twitter:image'), url),
    author: meta('author', 'article:author'),
    published: meta('article:published_time', 'date') || clean($('time[datetime]').first().attr('datetime')),
    keywords: meta('keywords'),
  };
  for (const key of Object.keys(out)) if (!out[key]) delete out[key];
  return out;
}

function contacts($: CheerioAPI, links: PageLink[]): ScrapedPage['contacts'] {
  const emails = new Set<string>();
  const phones = new Set<string>();
  const socials = new Set<string>();
  $('a[href]').each((_, a) => {
    const href = a.attribs.href.trim();
    if (/^mailto:/i.test(href)) {
      const mail = decodeURIComponent(href.slice(7).split('?')[0]).trim().toLowerCase();
      if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(mail)) emails.add(mail);
    } else if (/^tel:/i.test(href)) {
      const tel = decodeURIComponent(href.slice(4)).replace(/[^\d+]/g, '');
      if (tel.replace(/\D/g, '').length >= 7) phones.add(tel);
    }
  });
  for (const l of links) {
    const u = safely(() => new URL(l.url), null);
    if (!u || !SOCIAL_HOSTS.test(u.hostname)) continue;
    const wa = /^(wa\.me|api\.whatsapp\.com)$/i.test(u.hostname);
    const number = wa ? u.pathname.replace(/\D/g, '') || (u.searchParams.get('phone') ?? '').replace(/\D/g, '') : '';
    if (number.length >= 7) phones.add(`+${number}`);
    // A profile link, not a "share this page" button or the network's own home page.
    if (!wa && !SHARE_LINK.test(u.pathname + u.search) && u.pathname.length > 1) socials.add(l.url);
  }
  const found = findContacts($('body').text().replace(/\s+/g, ' '), 20);
  const digits = new Set([...phones].map(p => p.replace(/\D/g, '').slice(-10)));
  for (const p of found.phones) if (!digits.has(p.replace(/\D/g, '').slice(-10))) phones.add(p);
  for (const e of found.emails) emails.add(e);
  return { emails: [...emails].slice(0, 30), phones: [...phones].slice(0, 30), socials: [...socials].slice(0, 30) };
}

export function structured($: CheerioAPI): unknown[] {
  const out: unknown[] = [];
  let budget = 60_000;
  $('script[type="application/ld+json"]').each((_, s) => {
    const raw = $(s).text();
    if (raw.length > budget) return;
    const parsed = safely<unknown>(() => JSON.parse(raw), null);
    if (parsed === null) return;
    budget -= raw.length;
    out.push(...(Array.isArray(parsed) ? (parsed as unknown[]) : [parsed]));
  });
  return out.slice(0, 20);
}

function readField($: CheerioAPI, el: Element, attr: string | undefined, base: string): string {
  if (!attr) return clean($(el).text());
  const v = (el.attribs[attr] ?? '').trim();
  return v && ['href', 'src', 'action', 'poster'].includes(attr) ? normalizeUrl(v, base) || v : v;
}

/** Characters kept of all picked values of a page together, as much as of its text. */
const MAX_FIELD_CHARS = 200_000;
const MAX_FIELD_MATCHES = 500;

function pickFields($: CheerioAPI, url: string, opts: ParseOptions): Partial<ScrapedPage> {
  const fields: Record<string, string | string[] | null> = {};
  const issues: Record<string, FieldIssue> = {};
  const relocated: string[] = [];
  const fingerprints: Record<string, Fingerprint> = {};
  let left = MAX_FIELD_CHARS;
  let cut = false;
  const read = (el: Element, attr?: string) => {
    const whole = readField($, el, attr, url);
    const value = whole.slice(0, left);
    cut ||= value.length < whole.length;
    left -= value.length;
    return value;
  };
  for (const f of (opts.fields ?? []).slice(0, 30)) {
    cut = false;
    let found = safely(() => $(f.selector).toArray().filter(isTag), [] as Element[]);
    if (found.length) {
      fingerprints[f.selector] = fingerprint(found[0]);
    } else if (opts.fingerprints?.[f.selector]) {
      const again = relocate($, opts.fingerprints[f.selector]);
      if (again) {
        found = [again.el];
        relocated.push(f.name);
      }
    }
    if (!found.length) fields[f.name] = f.all || f.similar ? [] : null;
    else if (f.similar) fields[f.name] = findSimilar($, found[0]).map(el => read(el, f.attr));
    else if (f.all) fields[f.name] = found.slice(0, MAX_FIELD_MATCHES).map(el => read(el, f.attr));
    else fields[f.name] = read(found[0], f.attr);
    const values = [fields[f.name] ?? []].flat();
    if (!values.length) issues[f.name] = 'not found';
    else if (values.some(v => NOT_READY.test(v))) issues[f.name] = 'still loading';
    else if (cut || (f.all && !f.similar && found.length > MAX_FIELD_MATCHES)) issues[f.name] = 'cut short';
    else if (values.every(v => !v)) issues[f.name] = 'empty';
  }
  return { fields, relocated, fingerprints, ...(Object.keys(issues).length ? { issues } : {}) };
}

/** Removes page furniture, unless that would throw the content away with it (then the page is kept whole). */
function mainContent($: CheerioAPI): AnyNode[] {
  const body: Cheerio<AnyNode> = $('body').length ? $('body') : $.root();
  const total = clean(body.text()).length;
  const main = $(MAIN)
    .toArray()
    .map(el => ({ el, size: clean($(el).text()).length }))
    .sort((a, b) => b.size - a.size)[0];
  // A marked main area holding most of the text is the content; a tiny <main> wrapper is not trusted.
  const scope = main && main.size >= Math.max(250, total * 0.4) ? $(main.el) : body;
  const before = clean(scope.text()).length;
  const strip = (list: string) => {
    const copy = scope.clone();
    // Looked through as a page of its own, not with copy.find(): that compares the children of where it starts
    // with each other, which takes minutes when the text is 100,000 paragraphs under one element.
    const page = cheerio.load(copy[0]);
    // What stays whatever the list says: the copy itself, and each element that is or holds one of KEEP.
    const stays = new Set<AnyNode>([copy[0]]);
    for (const el of page(KEEP)) for (let up: AnyNode | null = el; up && !stays.has(up); up = up.parent) stays.add(up);
    page(list)
      .filter((_, el) => !stays.has(el))
      .remove();
    return copy;
  };
  // Firecrawl's misfire guard: when the full list eats most of a real page, redo with the cautious one.
  let kept = strip(FURNITURE);
  if (clean(kept.text()).length < before * 0.35) kept = strip(FURNITURE_SAFE);
  return clean(kept.text()).length >= Math.min(200, before * 0.25) ? kept.toArray() : scope.toArray();
}

export function parsePage(html: string, url: string, opts: ParseOptions = {}): ScrapedPage {
  const $ = cheerio.load(html);
  const base = normalizeUrl($('base[href]').attr('href') ?? '', url) || url;
  const meta = metadata($, url);
  const data = structured($);
  const picked = opts.fields?.length ? pickFields($, base, opts) : {};

  const links: PageLink[] = [];
  const seen = new Set<string>();
  $('a[href]').each((_, a) => {
    const href = normalizeUrl(a.attribs.href, base);
    if (!href || seen.has(href) || links.length >= 3000) return;
    seen.add(href);
    links.push({ url: href, text: clean($(a).text()).slice(0, 120) });
  });
  const found = contacts($, links);
  const images = [
    ...new Set(
      $('img')
        .toArray()
        .map(el => imageSrc(el, base))
        .filter(Boolean),
    ),
  ].slice(0, 300);

  $(NEVER).remove();
  $(ANCHOR_NOISE).remove();
  for (const sel of opts.excludeTags ?? []) safely(() => $(sel).remove(), null);
  const kept = (opts.includeTags ?? []).flatMap(sel => safely(() => $(sel).toArray(), []));
  const root: AnyNode[] = kept.length
    ? kept
    : opts.onlyMainContent === false
      ? $('body').length
        ? $('body').toArray()
        : $.root().toArray()
      : mainContent($);

  return {
    url,
    title: meta.title ?? '',
    markdown: toMarkdown($, root, base),
    ...(opts.includeHtml ? { html: root.map(n => $.html(n)).join('\n') } : {}),
    metadata: meta,
    links,
    images,
    contacts: found,
    structured: data,
    ...picked,
  };
}

/** A page's words for the AI browser: link targets and pictures cost tokens and add nothing its numbered list does not give. */
export function pageText(html: string, url: string, max: number): string {
  return parsePage(html, url)
    .markdown.replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .slice(0, max);
}

/** A page the reader engine already turned into markdown: links and contacts come from the text itself. */
export function parseMarkdownPage(markdown: string, url: string, title = ''): ScrapedPage {
  const links: PageLink[] = [];
  const seen = new Set<string>();
  for (const m of markdown.matchAll(/(!?)\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g)) {
    const href = normalizeUrl(m[3]);
    if (m[1] || !href || seen.has(href)) continue;
    seen.add(href);
    links.push({ url: href, text: m[2].slice(0, 120) });
  }
  const found = findContacts(markdown, 20);
  return {
    url,
    title: title || /^#\s+(.+)$/m.exec(markdown)?.[1] || '',
    markdown,
    metadata: title ? { title } : {},
    links,
    images: [...new Set([...markdown.matchAll(/!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/g)].map(m => m[1]))].slice(0, 300),
    contacts: { ...found, socials: [] },
    structured: [],
  };
}

export interface PageChange {
  status: 'new' | 'same' | 'changed';
  /** Lines that are on the page now and were not before, and the other way round (the first 40 of each). */
  added: string[];
  removed: string[];
}

/** What changed in a page's text since the last time it was read. */
export function changeSince(before: string | undefined, after: string): PageChange {
  if (before === undefined) return { status: 'new', added: [], removed: [] };
  const lines = (text: string) =>
    text
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean);
  const [was, now] = [lines(before), lines(after)];
  const only = (list: string[], other: Set<string>) =>
    [...new Set(list.filter(l => !other.has(l)))].slice(0, 40).map(l => l.slice(0, 300));
  const added = only(now, new Set(was));
  const removed = only(was, new Set(now));
  return { status: added.length || removed.length ? 'changed' : 'same', added, removed };
}
