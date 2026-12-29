/**
 * The marketing brief of one saved profile: its own start pages are read again, and an AI says what the
 * business sells and who buys from it. No social site is read and no link on a page is followed.
 * Nothing here is logged: the pages and the profile are other people's data.
 */
import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { fence, parseJson, UNTRUSTED_RULE } from '../sales-agent/sales-rules';
import type { Fetched, ScraperFetchService } from './scraper-fetch.service';
import type { ScrapedPage } from './scraper-html';
import { pageParser } from './scraper-parse';
import type { ProfileBrief, ProfileData, ProfileSource } from './scraper-profile-data';
import { Robots, sameSite, urlKey } from './scraper-urls';

const MAX_PAGES = 2;
const READ_MS = 45_000;
/** Shared by the pages: one page gets all of it, two get half each. Sized for Groq's 8,000 tokens a minute (Indian scripts take more tokens a character). */
const TEXT_CHARS = 4000;
const LINKS_CHARS = 600;
/** Fewer characters than this from all pages together: the AI is not asked. */
const MIN_CHARS = 120;

export interface BriefDeps {
  fetcher: ScraperFetchService;
  robots: (origin: string, signal: AbortSignal) => Promise<Robots>;
  /** One question to the AI; its answer as text. It throws what the caller of the route should see. */
  ask: (system: string, user: string) => Promise<string>;
  now: () => Date;
  reason: (err: unknown) => string;
  problemText: (problem: NonNullable<Fetched['problem']>) => string;
}

export interface BriefPage {
  url: string;
  title: string;
  description: string;
  /** The texts of the page's links: a website's menu says what it sells. */
  links: string;
  text: string;
}

/** The saved sources to read again: websites first, then link pages, at most two. */
export function briefSources(data: ProfileData): ProfileSource[] {
  return [...data.sources.filter(s => s.kind === 'site'), ...data.sources.filter(s => s.kind === 'hub')].slice(
    0,
    MAX_PAGES,
  );
}

/** The text without email addresses and phone-like numbers, in any script's digits (૯૮૨૫૦ too). */
export const withoutContacts = (text: string): string =>
  text.replace(/(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, ' ').replace(/\+?\p{Nd}[\p{Nd}\s().-]{7,}\p{Nd}/gu, ' ');

const oneLine = (text: string, most: number) => withoutContacts(text).replace(/\s+/g, ' ').trim().slice(0, most);

/** What of one page goes to the AI. */
export function briefPage(
  page: Pick<ScrapedPage, 'title' | 'markdown' | 'metadata' | 'links'>,
  url: string,
  chars: number,
): BriefPage {
  const seen = new Set<string>();
  const linkTexts: string[] = [];
  for (const link of page.links) {
    const text = link.text.trim();
    if (!text || text.length > 40 || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    linkTexts.push(text);
    if (linkTexts.length >= 40) break;
  }
  const text = withoutContacts(
    page.markdown
      .slice(0, chars * 5)
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim()
    .slice(0, chars);
  return {
    url,
    title: oneLine(page.title, 200),
    description: oneLine(page.metadata.description ?? '', 300),
    links: oneLine(linkTexts.join(' | '), LINKS_CHARS),
    text,
  };
}

export const BRIEF_SYSTEM = [
  "You describe a business for a marketer, from the text of the business's own public web pages.",
  'Answer in English with one JSON object and nothing else, in this shape:',
  '{"category":"","sells":[],"buyers":[],"places":[],"buyerInterests":[],"alikeInterests":[]}',
  'category: the kind of business in 2 to 5 words. sells: what it sells, one product or service each, at most 8. buyers: who buys from it, one kind of customer each, at most 5. places: the cities, regions or countries the pages name as where it works, at most 5.',
  'These four hold only what the pages say. When the pages do not say it, use "" or []. Never invent a product, a customer or a place.',
  'buyerInterests: at most 12 interest words to try in an ad tool to reach those buyers. alikeInterests: at most 8 interest words to try in an ad tool to reach the owners of businesses like this one. These two are your own suggestions: general interest names of 1 to 3 words, such as "Health insurance" or "Small business", never the name of this business.',
  "Never put a phone number, an email address or a person's name in the answer.",
  UNTRUSTED_RULE,
].join('\n');

/** The question: what the profile already says, then each page. No phone, email, address, account or person of the profile. */
export function briefPrompt(profile: { name: string; data: ProfileData }, pages: BriefPage[]): string {
  const { data } = profile;
  const known = [
    `Name: ${profile.name}`,
    ...(data.about ? [`About: ${data.about}`] : []),
    ...(data.keywords.length ? [`Keywords: ${data.keywords.join(', ').slice(0, 400)}`] : []),
  ].join('\n');
  return [
    fence(withoutContacts(known), 'profile'),
    ...pages.map(page =>
      fence(
        `Title: ${page.title}\nDescription: ${page.description}\nLinks on the page: ${page.links}\n\n${page.text}`,
        new URL(page.url).hostname,
      ),
    ),
  ].join('\n');
}

const text = (value: unknown, most: number) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, most) : '';

function list(value: unknown, count: number, most: number): string[] {
  if (!Array.isArray(value)) return [];
  const kept = new Map<string, string>();
  for (const item of value) {
    const clean = text(item, most);
    if (clean && !kept.has(clean.toLowerCase())) kept.set(clean.toLowerCase(), clean);
  }
  return [...kept.values()].slice(0, count);
}

/** The AI's answer in the brief's fixed fields, or null when it says nothing of use. */
export function readBrief(raw: string): Omit<ProfileBrief, 'from' | 'madeAt'> | null {
  const got = parseJson<unknown>(raw);
  if (!got || typeof got !== 'object' || Array.isArray(got)) return null;
  const o = got as Record<string, unknown>;
  const brief = {
    category: text(o.category, 60),
    sells: list(o.sells, 8, 80),
    buyers: list(o.buyers, 5, 120),
    places: list(o.places, 5, 60),
    buyerInterests: list(o.buyerInterests, 12, 40),
    alikeInterests: list(o.alikeInterests, 8, 40),
  };
  return brief.category || brief.sells.length || brief.buyers.length ? brief : null;
}

export async function makeBrief(
  profile: { name: string; data: ProfileData },
  signal: AbortSignal,
  deps: BriefDeps,
): Promise<ProfileBrief> {
  const sources = briefSources(profile.data);
  if (!sources.length) {
    throw new BadRequestException(
      'This profile has no website or link page to read. Build it again with its website on the line.',
    );
  }
  const reading = AbortSignal.any([signal, AbortSignal.timeout(READ_MS)]);
  const pages: BriefPage[] = [];
  const notes: string[] = [];
  const refused = (url: string) => `${url} was not read: the site's robots.txt asks programs not to.`;
  const unread = (url: string, why: string) => void notes.push(`${url} could not be read (${why}).`);

  for (const source of sources) {
    if (reading.aborted) break;
    try {
      let rules = await deps.robots(new URL(source.url).origin, reading);
      if (!rules.allowed(source.url)) {
        notes.push(refused(source.url));
        continue;
      }
      const got = await deps.fetcher.fetch(source.url, {
        engine: 'auto',
        proxy: 'never',
        direct: true,
        signal: reading,
      });
      if (!got.html || ['gone', 'blocked', 'error', 'not-html'].includes(got.problem ?? '')) {
        unread(source.url, got.problem ? deps.problemText(got.problem) : 'no page came back');
        continue;
      }
      // A website must still be the same site, a link page the same page; nothing of another answer is read.
      const same = source.kind === 'hub' ? urlKey(got.url) === urlKey(source.url) : sameSite(got.url, source.url);
      if (!same) {
        unread(source.url, `it now leads to ${new URL(got.url).hostname}`);
        continue;
      }
      if (new URL(got.url).origin !== new URL(source.url).origin) {
        rules = await deps.robots(new URL(got.url).origin, reading);
        if (!rules.allowed(got.url)) {
          notes.push(refused(source.url));
          continue;
        }
      }
      const page = await pageParser.run('parsePage', got.html, got.url);
      pages.push(briefPage(page, got.url, Math.floor(TEXT_CHARS / sources.length)));
    } catch (err) {
      if (!reading.aborted) unread(source.url, deps.reason(err));
    }
  }

  if (!pages.length) {
    throw new BadRequestException(
      `No page of this profile could be read. ${notes.join(' ') || 'Reading took longer than 45 seconds.'}`.slice(
        0,
        1000,
      ),
    );
  }
  const material = pages.reduce((sum, p) => sum + p.description.length + p.links.length + p.text.length, 0);
  if (material < MIN_CHARS) {
    throw new BadRequestException('The pages of this profile hold too little text to describe the business.');
  }
  const brief = readBrief(await deps.ask(BRIEF_SYSTEM, briefPrompt(profile, pages)));
  if (!brief) throw new BadGatewayException('The AI did not give a usable answer. Try again.');
  return { ...brief, from: pages.map(p => p.url), madeAt: deps.now().toISOString() };
}
