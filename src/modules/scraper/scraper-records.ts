import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import { isTag, isText } from 'domhandler';
import type { Element } from 'domhandler';
import { findPhoneNumbersInText, isSupportedCountry } from 'libphonenumber-js';
import type { CountryCode } from 'libphonenumber-js';
import { findContacts } from '../sales-agent/web-search';
import {
  clean,
  DataTable,
  dataTables,
  metadata,
  Paging,
  paging,
  SHARE_LINK,
  SOCIAL_HOSTS,
  structured,
} from './scraper-html';
import { isPageUrl, isTracker, normalizeUrl, sameSite, siteOf, urlKey } from './scraper-urls';

/**
 * Finds the people, businesses or things a page is about, whatever its layout: a table, cards, headings with text
 * under them, or one profile. It goes by what repeats and by what looks like a name, a number or a label, so no site
 * needs rules of its own. Pure: no network, and nothing is made up; every value is text of the page.
 */

/** One person, business or thing: values by column name. */
export type Row = Record<string, string>;
/** Columns every site shares, in the order they are shown; the site's own come after them. */
const STANDARD = ['Name', 'Phone', 'Email', 'Address', 'Website', 'Social'];
const LAST = ['Details', 'Link'];
/** Values that belong to one entry: the same one on several entries' pages is the site's own. */
const OWN = ['Phone', 'Email', 'Address', 'Website', 'Social'];

export interface List {
  rows: Row[];
  /** How many of them say how to reach them. */
  contacts: number;
  /** How the list is built; given to the next page, the same list is read there, even its last single entry. */
  shape: string;
}

export interface RecordsPage extends Paging {
  /** What the page lists, or null when nothing repeats. */
  list: List | null;
  /** How many entries the page says the whole list has ("1 to 25 of 1118"). */
  total?: number;
  /** The one thing the page is about, from its main part. */
  subject: Row;
  /** Whose site it is, header and footer included. */
  site: Row;
  /** Emails that the page writes only with its scripts on: a browser has to read it. */
  hidden: boolean;
  /** Pages of this site that usually hold its contact details, best first. */
  contactPages: string[];
}

// ---- what a piece of text is ------------------------------------------------------------------

const LABELS: [string, RegExp][] = [
  ['Fax', /\bfax\b|फैक्स|ફેક્સ/i],
  ['Email', /\be-?mails?\b|\bmail id\b|ई-?मेल|ઈ-?મેલ|ઇ-?મેલ/i],
  [
    'Phone',
    /\b(tele?phones?|phones?|mobiles?|mob|tel|cell|whats ?app|landline|helpline|toll[- ]?free|contact (no|nos|numbers?))\b|^(ph|call|call us|[tmp]|[tmp] ?\([ormh]\))$|फ़?ोन|मोबाइल|दूरभाष|ફોન|મોબાઈલ|મોબાઇલ|સંપર્ક નંબર/i,
  ],
  ['Website', /\b(web ?site|web ?page|home ?page|url)\b|^web$|वेबसाइट|વેબસાઇટ|વેબસાઈટ/i],
  ['Address', /\baddress\b|^(office|location|head office|registered office)$|\bपता\b|^पता|સરનામું/i],
];
const NAME_LABEL =
  /\b(name|company|firm|organi[sz]ation|title)\b|^(institute|hospital|school|college|bank|agency|member|doctor|faculty)$|नाम|નામ/i;
const NOT_A_NAME =
  /\b(father|mother|husband|spouse|user|file|domain|contact|bank|nominee|principal|director|state|city)\b/i;
const SERIAL = /^(#|(s|sr|sl|serial)\.?\s*(no|num|number)?\.?|no\.?|क्र\.?\s*(सं\.?)?|क्रम.*|અ\.?\s*નં\.?|ક્રમ.*)$/i;
/** Long numbers that are not to be called. */
const NOT_A_PHONE =
  /\b(gst(in)?|cin|pan|reg(istration)?|licen[cs]e|isbn|issn|account|a\/c|ifsc|order|invoice|sku|barcode|aadhaa?r|udyam|pin ?code|date|price|id)\b/i;
/** Words of buttons and menus. */
const GENERIC =
  /^((read|view|know|show|learn|see|load|find out|explore)( (more|all|less|details?|profile|map|now|on map|full profile))?|more( info(rmation)?| details)?|details?|profile|contact( us| info(rmation)?| details| now)?|(call|enquire|enquiry|chat|book|order|buy|apply|subscribe|visit|send)( (now|us|email|enquiry|message|website|site))?|e-?mail( us)?|phone|mobile|website|visit|directions?|get directions|map|share|home|photo|image|logo|close|menu|back|top|new|featured|follow( us)?|facebook|twitter|linkedin|instagram|youtube|whats ?app|add to (cart|basket|wishlist|compare)|sign (in|up)|log ?in|register|edit|print|download|pdf|vcard|click here|n\/?a|nil|none|-+|(see|view|read|show)\b.{0,20}\b(bio|profile|details?|more)\W*)$/i;

/** What stands in the page's code for an email that only its script writes. */
const HIDDEN_EMAIL = /\[email\s*protected\]/gi;
const HIDDEN_LINK = '/cdn-cgi/';

const labelOf = (text: string) => LABELS.find(([, r]) => r.test(text))?.[0];
/** A line that is only a label, with its value after it: "Phone", "E-mail ID". */
const isLabelLine = (text: string) =>
  text.length <= 25 && !/\d/.test(text) && !!labelOf(text) && text.split(' ').length <= 3;
const digits = (s: string) => s.replace(/\D/g, '');
const contactKey = (s: string) => (s.includes('@') ? s.toLowerCase() : digits(s).slice(-10));

/** "1961-2026", "19.09.2021" and "03/08/2026" have the digits of a phone number. */
const DATES =
  /^((1[5-9]|20)\d\d\s*[-–]\s*(1[5-9]|20)\d\d|\d{1,2}[./-]\d{1,2}[./-](19|20)?\d\d|(19|20)\d\d[./-]\d{1,2}[./-]\d{1,2})$/;
/** What may stand as a phone number when the page itself calls it one: "1912", "2550 1234 / 35". */
const LABELLED_PHONE = /^[+(\d][\d\s\-/().,+]{3,50}$/;

/** Phone numbers in a text, as written there; a number without a country code counts when it is valid in one of `countries`. */
function phonesIn(text: string, countries: CountryCode[]): string[] {
  if (!/\d(?:[^\d\n]{0,3}\d){6}/.test(text)) return [];
  // A comma parts two numbers, or the thousands of one that is not to be called.
  const parted = text.slice(0, 3000).replace(/,/g, '|');
  for (const [i, country] of countries.entries()) {
    const found = findPhoneNumbersInText(parted, country);
    const phones = found.map(f => clean(text.slice(f.startsAt, f.endsAt)).replace(/^\(\s*(?=[^)]*$)/, ''));
    // Eight digits without a country code are a number at home, but anything in a guessed country.
    const least = i || country === 'IN' || country === 'US' ? 10 : 7;
    if (found.length) return phones.filter(p => !DATES.test(p) && (p.startsWith('+') || digits(p).length >= least));
  }
  return [];
}

/** Where a number without a country code is probably from: the site's own country, then India, then the USA. */
function countriesOf(url: string, language: string): CountryCode[] {
  const tld = new URL(url).hostname.split('.').pop()!.toUpperCase().replace('UK', 'GB');
  const region = language.split(/[-_]/)[1]?.toUpperCase() ?? '';
  return [...new Set([tld, 'IN', region, 'US'])].filter((c): c is CountryCode => isSupportedCountry(c));
}

const isName = (s: string) =>
  s.length >= 2 &&
  s.length <= 150 &&
  /\p{L}{2}|\p{L}\.? ?\p{L}/u.test(s) &&
  !/@|^https?:|^www\./i.test(s) &&
  !GENERIC.test(s) &&
  !isLabelLine(s.replace(/\s*:$/, '')) &&
  !s.endsWith(':') &&
  digits(s).length < Math.max(7, s.length / 2);

/** A postal address by its look: a PIN, ZIP or postcode after a comma or a place name. */
const PLACE =
  /\b(road|rd|street|st|nagar|marg|lane|floor|near|opp|opposite|building|bldg|complex|society|colony|sector|plot|block|tower|house|chowk|circle|cross|main|market|bazaar|dist|district|taluka|india|p\.? ?o|box)\b/i;
const isAddress = (s: string) => {
  if (s.length < 15 || s.length > 300 || !s.includes(',')) return false;
  if (/,.*[\s,][A-Z]{2}\s+\d{5}(-\d{4})?\b/.test(s)) return true; // Cheyenne, WY 82001
  if (/\b[1-9]\d{2}\s?\d{3}\b/.test(s)) return PLACE.test(s) || /[-–]\s*[1-9]\d{2}\s?\d{3}\b/.test(s); // Ahmedabad - 380009
  return PLACE.test(s) && /\b[A-Z]{1,2}\d[A-Z\d]?\s+\d[A-Z]{2}\b/.test(s); // London SW1A 1AA
};

// ---- the page as lines ------------------------------------------------------------------------

interface Line {
  text: string;
  /** How much it looks like the name of the thing it stands in. */
  rank: number;
  /** Its element says it is a label (dt, th, class "label"). */
  label: boolean;
  address: boolean;
  /** A column name from its class or itemprop, "" when that says nothing. */
  key: string;
  phones: string[];
  emails: string[];
  outside: boolean;
  /** Its first words when they stand out from the rest: "<b>Acme Ltd</b> 12 High Street, …". */
  lead: string;
  /** The first of the two lines of an element: a label when several stand like that in one entry. */
  first: boolean;
  /** The sort of element it is, to tell whether two entries are built alike. */
  kind: string;
}
interface Anchor {
  href: string;
  text: string;
  at: number;
  phones: string[];
  emails: string[];
  outside: boolean;
}
/** A stretch of the page: its lines and its links. */
interface Span {
  from: number;
  to: number;
  linkFrom: number;
  linkTo: number;
}
interface Lines {
  lines: Line[];
  links: Anchor[];
  spans: Map<Element, Span>;
  countries: CountryCode[];
  url: string;
}

const BLOCKS = new Set(
  'address article aside blockquote body caption center dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr legend li main nav ol p pre section summary table tbody td tfoot th thead tr ul'.split(
    ' ',
  ),
);
const SKIP = new Set('script style noscript template svg canvas iframe object select textarea head'.split(' '));
const OUTSIDE =
  'nav, footer, aside, [role="navigation"], [role="contentinfo"], [role="banner"], #footer, .footer, #header';

/** Class words that say how a thing looks or where it sits, not what it is. */
const LOOKS =
  /^(\w*\d\w*|m[trblxy]?|p[trblxy]?|col|row|d|w|h|fs|fw|bg|text|txt|font|flex|grid|block|inline|hidden|visible|container|wrapper?|inner|outer|left|right|center|top|bottom|small|large|bold|muted|lead|clearfix|active|item|items|field|fields|views?|content|value|values|label|data|info|box|card|list|entry|post|elementor|widget|wp|et|pb|module|column|cell|element|component|media|body|main|section|heading|title|desc|the|has|is|no|js|css|sc|mui|chakra|ant|btn|button|link|icon|span|div|li|first|last|odd|even|full|auto|space|rounded|border|shadow|items|justify|align|self|truncate|uppercase|capitalize|leading|tracking|color|primary|secondary|dark|white|black|gray|grey|even|name|sm|md|lg|xl|xs|semibold|absolute|relative|fixed|sticky|red|green|blue|orange|yellow|purple|pink|min|max|normal|medium|regular|light|thin|italic|wrap|nowrap|underline|clamp|line|animated?|fade|pointer|cursor|opacity|overflow|gap|order|start|end|between|middle|baseline|sub|pos|vertical|horizontal|mobile|desktop|formatted)$/i;

function keyOf(attribs: Record<string, string>): string {
  const from = attribs.itemprop ?? '';
  for (const token of from ? [from] : (attribs.class ?? '').split(/\s+/)) {
    // Many classes on one element are its looks, not its meaning.
    if (/[:[\]/]/.test(token) || (!from && (attribs.class ?? '').trim().split(/\s+/).length > 3)) continue;
    const words = token
      .split('__')[0]
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .split(/[-_\s]+/)
      .filter(w => w && !LOOKS.test(w));
    const key = words.join(' ').toLowerCase();
    if (/\p{L}{3}/u.test(key) && key.length <= 30) return key[0].toUpperCase() + key.slice(1);
  }
  return '';
}

/** Whether an element holds one element only. Stops at the second: every line asks, and a list can hold 100,000. */
const holdsOne = (el: Element) => {
  let held = 0;
  for (const c of el.children) if (isTag(c) && ++held > 1) return false;
  return held === 1;
};

function readLines($: CheerioAPI, url: string, base: string, language: string): Lines {
  const out: Lines = { lines: [], links: [], spans: new Map(), countries: countriesOf(url, language), url };
  const outsideOf = new Set($<Element, string>(OUTSIDE).toArray());
  // A header inside an entry holds its name; the page's own header does not.
  for (const el of $('header').toArray()) if (!$(el).closest('main, article, li, section').length) outsideOf.add(el);
  let text = '';
  let at: Element | null = null;
  let outside = false;

  const flush = () => {
    const line = clean(text.replace(HIDDEN_EMAIL, '').replace(/¶\s*$/, ''));
    if (line && at) out.lines.push(describe(at, line));
    text = '';
    at = null;
  };
  const describe = (el: Element, line: string): Line => {
    // An element that is the only thing in its parent is described by the parent too: <div class="name"><a>…
    const chain = [el];
    while (chain.length < 4) {
      const up = chain[chain.length - 1].parent;
      if (!up || !isTag(up) || !holdsOne(up)) break;
      chain.push(up);
    }
    const names = chain.map(e => `${e.attribs.class ?? ''} ${e.attribs.id ?? ''}`).join(' ');
    const tags = chain.map(e => e.name);
    const has = (word: string) => new RegExp(`(^|[-_\\s])(${word})($|[-_\\s])`, 'i').test(names);
    const rank = chain.some(e => /\bname\b/i.test(e.attribs.itemprop ?? ''))
      ? 6
      : has('name|fn')
        ? 5
        : tags.some(t => /^h[1-6]$/.test(t))
          ? 4
          : has('title|heading')
            ? 3
            : tags.some(t => ['a', 'strong', 'b'].includes(t)) || chain.some(e => $(e).is(':has(> b, > strong)'))
              ? 2
              : 1;
    // A name cut short on the page ("A Light in the …") often stands in full in its title.
    const whole = /(…|\.\.\.)$/.test(line)
      ? [...chain, ...$(el).find('[title]')]
          .map(e => clean(e.attribs.title))
          .find(t => t.startsWith(line.replace(/\s*(…|\.\.\.)$/, '')))
      : undefined;
    return {
      text: whole ?? line,
      rank,
      kind: signature(el),
      first: false,
      lead: leadOf(el, line),
      label: tags.some(t => t === 'dt' || t === 'th') || has('label'),
      address:
        tags.includes('address') ||
        has('address|addr|adr') ||
        chain.some(e => /address/i.test(e.attribs.itemprop ?? '')),
      key: chain.map(e => keyOf(e.attribs)).find(Boolean) ?? '',
      phones: phonesIn(line, out.countries),
      emails: findContacts(line, 20).emails,
      outside,
    };
  };
  const leadOf = (el: Element, line: string) => {
    const first = el.children.find(c => !isText(c) || c.data.trim());
    if (!first || !isTag(first) || !['b', 'strong', 'a'].includes(first.name)) return '';
    const lead = clean($(first).text()).replace(/[\s,:;–-]+$/, '');
    if (lead.length >= line.length || !line.startsWith(lead) || !isName(lead)) return '';
    return /^\s*[:：]/.test(line.slice(lead.length)) ? '' : lead; // "<b>Company:</b> Acme" starts with a label
  };
  const link = (el: Element) => {
    const href = (el.attribs.href ?? '').trim();
    const said = safeDecode(href.replace(/^\w+:/, '').split('?')[0]).trim();
    const phones: string[] = [];
    const emails: string[] = [];
    if (/^(tel|callto|sms):/i.test(href) && digits(said).length >= 7) phones.push(said.replace(/^\/\//, ''));
    if (/^mailto:/i.test(href)) emails.push(...findContacts(said, 5).emails);
    const wa = /^https?:\/\/(?:wa\.me|api\.whatsapp\.com)\/(?:.*?[?&]phone=)?\+?(\d{8,15})/i.exec(href);
    if (wa) phones.push(`+${wa[1]}`);
    out.links.push({
      href: /^(#|javascript:|$)/i.test(href) || href.includes(HIDDEN_LINK) ? '' : normalizeUrl(href, base),
      text: clean($(el).text()).slice(0, 200),
      at: out.lines.length,
      phones,
      emails,
      outside,
    });
  };
  /** `inline`: the parent has words of its own, so this element is part of its sentence and not a field. */
  const visit = (el: Element, inline: boolean, owner: Element) => {
    const was = outside;
    outside ||= outsideOf.has(el);
    const from = { from: out.lines.length, linkFrom: out.links.length };
    if (el.name === 'a' && el.attribs.href) link(el);
    const sentence = inline || /^h[1-6]$/.test(el.name) || el.children.some(c => isText(c) && c.data.trim());
    for (const c of el.children) {
      if (isText(c)) {
        if (c.data.trim()) at ??= owner;
        text += c.data;
      } else if (isTag(c) && !SKIP.has(c.name)) {
        if (c.name === 'br') {
          flush();
          continue;
        }
        const own = BLOCKS.has(c.name) || !sentence;
        if (own) flush();
        visit(c, !own, own ? c : owner);
        if (own) flush();
      }
    }
    if (!inline) {
      flush();
      out.spans.set(el, { ...from, to: out.lines.length, linkTo: out.links.length });
    }
    outside = was;
  };
  const body = $('body')[0] as Element | undefined;
  if (body) visit(body, false, body);
  for (const s of out.spans.values()) if (s.to - s.from === 2) out.lines[s.from].first = true;
  return out;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// ---- a stretch of the page as one entry -------------------------------------------------------

/** A set of phones or emails in which the same number, written in two ways, is kept once. */
function distinct(values: string[], max = 10): string {
  const seen = new Map<string, string>();
  for (const v of values) if (!seen.has(contactKey(v))) seen.set(contactKey(v), v);
  return [...seen.values()].slice(0, max).join(', ');
}

/** "Name / A. Shah / Reg. no. / 123": the labels of an entry whose fields are all built as a label and a value. */
function labelsIn(lines: Line[], strict = false): Set<Line> {
  const kinds = new Map<string, Line[]>();
  for (const l of lines) {
    if (!l.first || l.text.length > 40 || /^h\d/.test(l.kind)) continue;
    // Added to, not copied with each one: a page can hold 100,000 lines of one kind.
    const same = kinds.get(l.kind);
    if (same) same.push(l);
    else kinds.set(l.kind, [l]);
  }
  // `strict`, for a whole page: one of them must be a "Phone" or the like, or they are the headings of its parts.
  return new Set([...kinds.values()].filter(k => k.length >= 3 && (!strict || k.some(l => labelOf(l.text)))).flat());
}

/** A line without its name, numbers, emails and web addresses. */
const restOf = (l: Line) =>
  clean(
    [l.lead, ...l.phones, ...l.emails]
      .reduce((s, v) => (v ? s.replace(v, ' ') : s), l.text)
      .replace(/https?:\/\/\S+|\bwww\.\S+/g, ' '),
  ).replace(/^[\s,;:|–-]+|[\s,;:|–-]+$/g, '');

function readRow(page: Lines, span: Span, full: boolean, inside = true): Row {
  const { url } = page;
  const lines = page.lines.slice(span.from, span.to).filter(l => !inside || !l.outside);
  const links = page.links.slice(span.linkFrom, span.linkTo).filter(l => !inside || !l.outside);
  const row: Row = {};
  const extra: Row = {};
  const phones: string[] = [];
  const emails: string[] = [];
  const used = new Set<Line>();
  const labels = labelsIn(lines, !full);
  let called = '';
  let calledName = false;

  /** Puts a labelled value where it belongs. */
  const put = (label: string, line: Line, value: string) => {
    const column = labelOf(label);
    if (column === 'Phone' || column === 'Email') {
      phones.push(...line.phones);
      emails.push(...line.emails);
      // A number too short or too odd to be recognised still is one when the page calls it so.
      if (column === 'Phone' && !line.phones.length && LABELLED_PHONE.test(value) && !DATES.test(value)) {
        const parts = value.split(/\s*,\s*/);
        phones.push(...parts.filter(p => digits(p).length >= (parts.length > 1 ? 5 : 4)));
      }
      // "Email: r.shah" with the rest left out is not an address to write to, but worth showing.
      if (column === 'Email' && !line.emails.length && /^[\w.+-]{3,60}$/.test(value)) extra['Email as written'] = value;
    } else if (column === 'Website') {
      if (/^(https?:\/\/|www\.)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(value)) row.Website ??= value;
    } else if (column) {
      if (row[column] && row[column] !== value) extra[label] ??= value;
      else if (column !== 'Address' || /\p{L}{4}/u.test(value)) row[column] = value;
      emails.push(...line.emails);
    } else {
      const name = label[0].toUpperCase() + label.slice(1);
      if (!calledName && NAME_LABEL.test(label) && !NOT_A_NAME.test(label) && isName(value)) {
        calledName = /^(full |company |firm )?name\b|नाम|નામ/i.test(label);
        if (!called || calledName) called = value;
      }
      // "Contact: a@b.com" is in the Email column already.
      const only = [...line.phones, ...line.emails].reduce((s, v) => s.replace(v, ''), value);
      if (only === value || /[\p{L}\d]{2}/u.test(only)) extra[name] = extra[name] ? `${extra[name]}, ${value}` : value;
      if (!NOT_A_PHONE.test(label)) phones.push(...line.phones);
      emails.push(...line.emails);
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const next = lines[i + 1];
    const pair = /^([^:：]{1,40}?)\s*[:：]\s*(\S.*)$/.exec(line.text);
    const label = pair?.[1] ?? line.text.replace(/\s*[:：]\s*$/, '');
    const words = label.split(' ').length;
    // "Sapiens: A Brief History" as a heading is a name, "Name: Asha" is not.
    const whole = line.rank >= 4 && !labelOf(label) && !NAME_LABEL.test(label);
    const looksLabel =
      /\p{L}/u.test(label) && !/^https?$/i.test(label) && !/\d$/.test(label) && words <= 5 && !/\d{3}/.test(label);
    if (pair && !whole && looksLabel && (labelOf(label) || line.label || (words <= 4 && pair[2].length <= 300))) {
      put(label, line, pair[2]);
      used.add(line);
    } else if (!pair && label !== line.text && looksLabel && next?.text.endsWith(':')) {
      used.add(line); // a label left empty: the next line is the next label
    } else if (
      !pair &&
      next &&
      looksLabel &&
      label.length <= 40 &&
      !next.label &&
      (labels.has(line) || !isLabelLine(next.text)) &&
      (((line.label || labels.has(line)) && next.text.length <= 1000) ||
        label !== line.text ||
        isLabelLine(line.text)) &&
      // "Contact" over a name is a heading; "Phone" over a number is a label.
      (labelOf(label) !== 'Phone' || labels.has(line) || digits(next.text).length >= 5)
    ) {
      put(label, next, next.text);
      used.add(line).add(next);
      i++;
    }
  }
  // "a.shah[at]example.in": shown the way its owner chose to write it.
  for (const l of lines) {
    const spelt = used.has(l) ? null : /^[\w.+-]+\s*[[({]\s*at\s*[\])}]\s*\S.{2,60}$/i.exec(l.text);
    if (spelt) {
      extra['Email as written'] ??= spelt[0];
      used.add(l);
    }
  }
  const rest = lines.filter(l => !used.has(l));
  for (const l of rest) {
    if (NOT_A_PHONE.test(l.text) && !labelOf(l.text)) continue;
    phones.push(...l.phones);
    emails.push(...l.emails);
  }
  for (const l of links) {
    phones.push(...l.phones);
    emails.push(...l.emails);
  }

  const best = Math.max(0, ...rest.filter(l => isName(l.lead || l.text)).map(l => l.rank));
  const name = rest.find(l => l.rank === best && isName(l.lead || l.text));
  // "Name: …" is the name; "Company: …" is one when nothing else is.
  if (called && (!name || calledName)) row.Name = called;
  else if (name) row.Name = name.lead || name.text;
  if (!row.Address) {
    const lineOf = rest.find(
      l =>
        l !== name &&
        l.address &&
        // In an entry "Ithaca" will do; elsewhere the class may stand on anything.
        (inside ? /\p{L}{4}/u : /\p{L}{4}.*[\d,]/u).test(l.text) &&
        !l.phones.length &&
        !l.emails.length,
    );
    const found = lineOf ?? rest.find(l => isAddress(restOf(l)));
    if (found) {
      // An address is often written on several lines, the PIN code on the last.
      const at = rest.indexOf(found);
      const group = found.address
        ? rest.slice(at).filter(l => l.address && !l.phones.length && !l.emails.length)
        : [found];
      row.Address = [...new Set(group.map(restOf))].join(', ').slice(0, 400);
      for (const l of group) used.add(l);
    }
  }
  if (phones.length) row.Phone = distinct(phones);
  if (emails.length) row.Email = distinct(emails);

  const socials: string[] = [];
  for (const l of links) {
    const host = l.href && new URL(l.href).hostname;
    if (!host || isTracker(l.href)) continue;
    if (SOCIAL_HOSTS.test(host)) {
      if (
        !/^(wa\.me|api\.whatsapp\.com)$/i.test(host) &&
        !SHARE_LINK.test(l.href) &&
        new URL(l.href).pathname.length > 1
      )
        socials.push(l.href);
    } else if (siteOf(l.href) !== siteOf(url)) {
      if (!/(^|\.)(google|goo|bing|apple|openstreetmap|play)\.[a-z.]+$/i.test(host)) row.Website ??= l.href;
    }
  }
  if (socials.length) row.Social = [...new Set(socials)].slice(0, 6).join(', ');
  const own = links.filter(
    l => l.href && siteOf(l.href) === siteOf(url) && isPageUrl(l.href) && urlKey(l.href) !== urlKey(url),
  );
  // The name's own link, a "View profile", a picture's, or the only one there is; any other may lead to a category.
  const linked =
    own.find(l => name && l.text.includes(name.lead || name.text)) ??
    own.find(l => !l.text || GENERIC.test(l.text)) ??
    (new Set(own.map(l => urlKey(l.href))).size === 1 ? own[0] : undefined);
  if (linked) row.Link = linked.href;

  Object.assign(row, Object.fromEntries(Object.entries(extra).filter(([k]) => !(k in row))));
  if (!full) return row;
  const details: string[] = [];
  for (const l of rest) {
    if (l === name && l.lead && restOf(l) !== row.Address) details.push(restOf(l));
    if (l === name || used.has(l) || GENERIC.test(l.text) || isLabelLine(l.text)) continue;
    const left = [...l.phones, ...l.emails].reduce((s, v) => s.replace(v, ''), l.text).toLowerCase();
    if ((l.phones.length || l.emails.length) && (left.match(/\p{L}/gu)?.length ?? 0) < 12) continue;
    if (l.text === row.Name || !/[\p{L}\d]/u.test(l.text)) continue;
    if (l.key && !(l.key in row)) row[l.key] = l.text.slice(0, 500);
    else if (l.key && row[l.key].length < 300 && !STANDARD.includes(l.key)) row[l.key] += `, ${l.text}`.slice(0, 200);
    else details.push(l.text);
  }
  if (details.length) row.Details = details.join(' | ').slice(0, 800);
  return row;
}

// ---- what repeats -----------------------------------------------------------------------------

/** Class words that differ between entries of one list. */
const VARYING =
  /\d|^(first|last|odd|even|active|selected|current|open|show|hidden|featured|sticky)$|(^|-)(tag|category|status|format)-/i;

function signature(el: Element): string {
  const classes = (el.attribs.class ?? '').split(/\s+/).filter(c => c && !VARYING.test(c));
  return `${el.name}.${classes.sort().join('.')}`;
}

/** Every way the page repeats itself: elements of one kind, children of one parent, and headings with what follows. */
function repeats(page: Lines): [string, Span[]][] {
  const kinds = new Map<string, Span[]>();
  const ids = new Map<Element, number>();
  const add = (key: string, span: Span) => {
    if (span.to === span.from && span.linkTo === span.linkFrom) return;
    if (page.lines[span.from]?.outside) return;
    const list = kinds.get(key);
    if (list) list.push(span);
    else kinds.set(key, [span]);
  };
  for (const [el, span] of page.spans) {
    const up = el.parent && isTag(el.parent) ? el.parent : null;
    if (!up) continue;
    if (!ids.has(up)) ids.set(up, ids.size);
    const sign = signature(el);
    add(sign.endsWith('.') ? `${signature(up)}>${el.name}` : sign, span);
    add(`${ids.get(up)}>${el.name}`, span);
    for (const h of ['h2', 'h3', 'h4', 'h5', 'h6']) {
      const heads = el.children.filter((c): c is Element => isTag(c) && c.name === h && page.spans.has(c));
      heads.forEach((c, i) => {
        const start = page.spans.get(c)!;
        const end = heads[i + 1] ? page.spans.get(heads[i + 1])! : null;
        add(`${ids.size}#${span.from}#${h}`, {
          from: start.from,
          linkFrom: start.linkFrom,
          to: end?.from ?? span.to,
          linkTo: end?.linkFrom ?? span.linkTo,
        });
      });
    }
  }
  return [...kinds].map(([key, spans]) => {
    // Of entries inside one another (div in div with the same class) the outer one is the entry.
    const sorted = spans.sort((a, b) => a.from - b.from || b.to - a.to);
    let end = -1;
    const outer = sorted.filter(s => {
      if (s.from < end) return false;
      end = Math.max(end, s.to);
      return true;
    });
    return [key, outer];
  });
}

const reachable = (row: Row) => !!(row.Phone || row.Email);

const worth = (contact: { phone: boolean; email: boolean }, fields: number) =>
  (contact.phone ? 3 : 0) + (contact.email ? 3 : 0) + Math.sqrt(Math.min(fields, 16));

/** How much of an entry is built the way most of the others are, 0 to 1. */
function likeness(entries: string[][]): { alike: number; odd: boolean[] } {
  const count = new Map<string, number>();
  const kinds = entries.map(e => new Set(e));
  for (const k of kinds.flatMap(e => [...e])) count.set(k, (count.get(k) ?? 0) + 1);
  const usual = kinds.map(e => [...e].filter(k => count.get(k)! >= entries.length * 0.5).length / (e.size || 1));
  return { alike: usual.reduce((a, b) => a + b, 0) / entries.length, odd: usual.map(u => u < 0.34) };
}

interface Group {
  spans: Span[];
  score: number;
  shape: string;
}

function bestGroup(page: Lines, shape?: string): Group | null {
  // Counted once from the start, so a stretch of any length is judged at once.
  const sums = { phone: [0], email: [0], linkPhone: [0], linkEmail: [0] };
  const push = (to: number[], n: number) => to.push(to[to.length - 1] + n);
  for (const l of page.lines) {
    push(sums.phone, l.phones.length);
    push(sums.email, l.emails.length);
  }
  for (const l of page.links) {
    push(sums.linkPhone, l.phones.length);
    push(sums.linkEmail, l.emails.length);
  }
  const has = (s: Span) => ({
    phone: sums.phone[s.to] > sums.phone[s.from] || sums.linkPhone[s.linkTo] > sums.linkPhone[s.linkFrom],
    email: sums.email[s.to] > sums.email[s.from] || sums.linkEmail[s.linkTo] > sums.linkEmail[s.linkFrom],
  });
  let best: Group | null = null;
  for (const [key, all] of repeats(page)) {
    const known = key === shape;
    if (all.length < 2 && !known) continue;
    const entries = all.map(span => ({ span, contact: has(span), fields: span.to - span.from }));
    // An entry says more than one thing, or how to reach someone.
    const real = entries.filter(e => e.fields >= 2 || e.contact.phone || e.contact.email);
    const reachable = real.filter(e => e.contact.phone || e.contact.email).length;
    if (known && real.length) return { spans: real.map(e => e.span), score: Infinity, shape: key };
    if (real.length < 3 && reachable < 2) continue;
    if (real.length < all.length * 0.5) continue;
    const names = real.map(e => {
      const all = page.lines.slice(e.span.from, Math.min(e.span.to, e.span.from + 30));
      const labels = labelsIn(all);
      const lines = all.filter(l => !labels.has(l));
      const top = Math.max(0, ...lines.filter(l => isName(l.lead || l.text)).map(l => l.rank));
      const named = lines.find(l => l.rank === top && isName(l.lead || l.text));
      return (named?.lead || named?.text)?.toLowerCase();
    });
    // Lines of an entry ("Phone …", "Address …") repeat too, but their first words are the same few labels.
    const unique = new Set(names.filter(Boolean)).size / real.length;
    if (unique < 0.6) continue;
    const { alike, odd } = likeness(real.map(e => page.lines.slice(e.span.from, e.span.to).map(l => l.kind)));
    // The parts of a page ("About", "Our plans", "Reviews") repeat an element too, but each is built its own way.
    if (alike < (reachable >= real.length * 0.3 ? 0.3 : 0.6)) continue;
    const score = real.reduce((sum, e) => sum + worth(e.contact, e.fields), 0) * unique * alike;
    if (!best || score > best.score * 1.001) {
      // A filter form or a "see all" box between the entries is not one of them.
      const spans = real.filter((e, i) => !odd[i] || e.contact.phone || e.contact.email).map(e => e.span);
      best = { spans, score, shape: key };
    }
  }
  return best;
}

// ---- tables -----------------------------------------------------------------------------------

/** The header, or one like it further down: a header of two rows, or repeated every twenty. */
const isHeader = (row: string[], header: string[]) =>
  row === header || row.filter((c, i) => c && c === header[i]).length > row.filter(Boolean).length / 2;

function tableRows(t: DataTable, page: Lines, base: string) {
  const width = t.rows[0].length;
  const looksHead = t.rows[0].every(
    h => h.length <= 200 && !phonesIn(h, page.countries).length && !/@|https?:|www\./.test(h),
  );
  const named = t.rows[0].filter(h => labelOf(h) || NAME_LABEL.test(h) || SERIAL.test(h)).length;
  const headed = looksHead && (t.headed || named >= 2 || (named === 1 && width <= 3));
  const at = t.rows.map((_, i) => i).filter(i => !headed || !isHeader(t.rows[i], t.rows[0]));
  const body = at.map(i => t.rows[i]);
  const links = at.map(i => t.links[i]);
  // Two columns without a header are "label, value" lines of one thing: read as such, not as a list.
  if (width < 2 || !body.length || (!headed && (width < 3 || body.length < 2))) return null;
  // Labels down the first column: one entry, its fields under each other.
  if (width === 2 && body.filter(r => labelOf(r[0])).length >= Math.min(2, body.length)) return null;
  const taken = new Set<string>();
  const columns = t.rows[0].map((h, i) => {
    if (!headed) return `Column ${i + 1}`;
    if (SERIAL.test(h)) return '';
    const kinds = LABELS.filter(([, r]) => r.test(h));
    // "Address / Phone / Email" in one cell stays whole; its phone and email are picked out of it below.
    let column = kinds.length === 1 ? kinds[0][0] : h || `Column ${i + 1}`;
    if (!kinds.length && NAME_LABEL.test(h) && !NOT_A_NAME.test(h)) column = 'Name';
    if (taken.has(column)) column = taken.has(h) ? `${h} (${i + 1})` : h;
    taken.add(column);
    return column;
  });
  if (!taken.has('Name')) {
    // The name is the first column of words that hardly repeat.
    const at = columns.findIndex((c, i) => {
      const values = body.map(r => r[i]).filter(isName);
      return (
        c && !STANDARD.includes(c) && values.length >= body.length * 0.8 && new Set(values).size >= values.length * 0.7
      );
    });
    if (at >= 0) columns[at] = 'Name';
    else if (!headed) return null; // a table used to lay out text
  }
  let score = 0;
  const rows = body.map((cells, n) => {
    const row: Row = {};
    cells = cells.map(c => clean(c.replace(HIDDEN_EMAIL, '')));
    cells.forEach((c, i) => {
      if (columns[i] && c) row[columns[i]] = c;
    });
    const phones = cells.flatMap((c, i) => (NOT_A_PHONE.test(columns[i]) ? [] : phonesIn(c, page.countries)));
    const emails = cells.flatMap(c => findContacts(c, 10).emails);
    if (!row.Phone && phones.length) row.Phone = distinct(phones);
    if (!row.Email && emails.length) row.Email = distinct(emails);
    const href = normalizeUrl(links[n] ?? '', base);
    if (links[n] && href && isPageUrl(href) && !href.includes(HIDDEN_LINK)) {
      if (sameSite(href, page.url)) row.Link = href;
      else if (!SOCIAL_HOSTS.test(new URL(href).hostname)) row.Website ??= href;
    }
    score += worth({ phone: !!row.Phone, email: !!row.Email }, Object.keys(row).length);
    return row;
  });
  return {
    rows,
    score: score * 1.15,
    shape: `table ${columns.join('|')}`,
    contacts: rows.filter(reachable).length,
    at: t.at,
  };
}

// ---- schema.org -------------------------------------------------------------------------------

type Json = Record<string, unknown>;
const isJson = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const words = (v: unknown): string => {
  if (typeof v === 'string' || typeof v === 'number') return clean(cheerio.load(String(v)).text());
  if (Array.isArray(v)) return v.map(words).filter(Boolean).join(', ');
  return isJson(v) ? words(v.name ?? v['@value'] ?? '') : '';
};

function fromSchema(node: Json, url: string): Row {
  const row: Row = {};
  const set = (key: string, value: string) => {
    if (value) row[key] = value.slice(0, 500);
  };
  const points = [node, ...[node.contactPoint].flat().filter(isJson)];
  const address = [node.address].flat()[0];
  set('Name', words(node.name));
  set('Phone', distinct(points.flatMap(p => words(p.telephone).split(', ')).filter(Boolean)));
  set('Email', distinct(points.flatMap(p => findContacts(words(p.email), 5).emails)));
  set(
    'Address',
    isJson(address)
      ? ['streetAddress', 'addressLocality', 'addressRegion', 'postalCode', 'addressCountry']
          .map(k => words(address[k]))
          .filter(Boolean)
          .join(', ')
      : words(address),
  );
  const links = [node.url, ...[node.sameAs].flat()].map(u => (typeof u === 'string' ? normalizeUrl(u, url) : ''));
  set('Social', links.filter(u => u && SOCIAL_HOSTS.test(new URL(u).hostname)).join(', '));
  if (links[0] && siteOf(links[0]) === siteOf(url)) set('Link', links[0]);
  else if (links[0] && !SOCIAL_HOSTS.test(new URL(links[0]).hostname)) set('Website', links[0]);
  set('Job title', words(node.jobTitle));
  const offer = [node.offers].flat()[0];
  if (isJson(offer)) set('Price', [words(offer.priceCurrency), words(offer.price ?? offer.lowPrice)].join(' ').trim());
  if (isJson(node.aggregateRating)) set('Rating', words(node.aggregateRating.ratingValue));
  return row;
}

/** The site's machine-readable entries: people, businesses and products, with those listed inside others. */
function schemaRows($: CheerioAPI, url: string): Row[] {
  const out: Row[] = [];
  const visit = (v: unknown, depth: number) => {
    if (depth > 6 || out.length >= 2000) return;
    if (Array.isArray(v)) return v.forEach(x => visit(x, depth + 1));
    if (!isJson(v)) return;
    const type = [v['@type']].flat().join(' ');
    if (/WebPage|WebSite|Breadcrumb|ImageObject|SearchAction|Article|Posting$|Review$|Rating/.test(type)) {
      return visit([v.mainEntity, v.about], depth + 1);
    }
    if (v.name && (v.telephone || v.email || v.address || v.contactPoint || v.offers || v.jobTitle)) {
      out.push(fromSchema(v, url));
    }
    visit([v['@graph'], v.itemListElement, v.item, v.mainEntity, v.member, v.employee, v.department], depth + 1);
  };
  visit(structured($), 0);
  return out;
}

// ---- the page ---------------------------------------------------------------------------------

const CONTACT_PAGE =
  /contact|reach[-_ ]?us|get[-_ ]?in[-_ ]?touch|संपर्क|સંપર્ક|(^|[^a-z])(about|team|staff|people|leadership|management|faculty|directory|branch(es)?|offices?|locations?|stores?|dealers?|imprint|impressum|support)([^a-z]|$)/i;

/** Of the names a page gives its site, the one its address agrees with ("licindia.in": Life Insurance Corporation). */
function siteName(names: (string | undefined)[], url: string): string {
  const label = siteOf(url).split('.')[0].toLowerCase();
  const agrees = (name: string) => {
    const plain = name.toLowerCase().replace(/[^\p{L}\d]/gu, '');
    const initials = [...name.matchAll(/(?<![\p{L}\d])[\p{Lu}\d]/gu)].join('').toLowerCase().slice(0, 3);
    return (
      plain.includes(label) ||
      (plain.length > 3 && label.includes(plain)) ||
      (initials.length > 2 && label.startsWith(initials))
    );
  };
  const given = names.filter(n => n !== undefined && n !== '');
  return given.find(agrees) ?? given[0] ?? new URL(url).hostname;
}

/** The 1118 of "1 to 25 of 1118 records", when it counts these `rows` and not something else. */
function totalOf(text: string, rows: number): number | undefined {
  for (const m of text.matchAll(
    /\b(\d[\d,]*) ?(?:to|-|–|—) ?(\d[\d,]*) ?(?:out )?of ?(?:about |total )?(\d[\d,]*)/gi,
  )) {
    const [from, to, total] = m.slice(1).map(n => Number(n.replace(/,/g, '')));
    if (total >= to && Math.abs(to - from + 1 - rows) <= 1) return total;
  }
  return undefined;
}

/** `shape`: the list of the page before, to be read on. */
export function recordsPage(html: string, url: string, shape?: string): RecordsPage {
  const $ = cheerio.load(html);
  const base = normalizeUrl($('base[href]').attr('href') ?? '', url) || url;
  const meta = metadata($, url);
  const page = readLines($, url, base, meta.language ?? '');
  const schema = schemaRows($, url);

  const tables = dataTables($)
    .map(t => tableRows(t, page, base))
    .filter(t => t !== null)
    .sort((a, b) => Number(b.shape === shape) - Number(a.shape === shape) || b.score - a.score);
  // One list is often split over several tables, by state or by office.
  const joined = tables
    .filter(t => t === tables[0] || t.shape === tables[0].shape || (tables[0].contacts > 0 && t.contacts > 0))
    .sort((a, b) => a.at - b.at);
  const tableScore = shape && tables[0]?.shape === shape ? Infinity : joined.reduce((sum, t) => sum + t.score, 0);
  const group = tableScore === Infinity ? null : bestGroup(page, shape);
  let list: RecordsPage['list'] = null;
  if (tables[0] && tableScore >= (group?.score ?? 0) * 0.9) {
    list = { rows: joined.flatMap(t => t.rows), contacts: 0, shape: tables[0].shape };
  } else if (group) {
    list = { rows: group.spans.map(s => readRow(page, s, true)), contacts: 0, shape: group.shape };
  }
  const listed = (rows: Row[]) => rows.filter(reachable).length;
  if (
    schema.length >= 3 &&
    schema.length >= (list?.rows.length ?? 0) * 0.8 &&
    listed(schema) > listed(list?.rows ?? [])
  ) {
    list = { rows: schema, contacts: 0, shape: 'schema' };
  } else if (list && schema.length) {
    const byName = new Map(schema.map(r => [r.Name?.toLowerCase(), r]));
    for (const row of list.rows) {
      const more = byName.get(row.Name?.toLowerCase());
      if (row.Name && more) for (const [k, v] of Object.entries(more)) row[k] ??= v;
    }
  }
  if (list) {
    list.rows = list.rows.filter(r => r.Name || reachable(r) || Object.keys(r).length > 2);
    list.contacts = listed(list.rows);
    if (list.rows.length < (shape ? 1 : 2)) list = null;
  }

  const total = list ? totalOf(page.lines.map(l => l.text).join(' '), list.rows.length) : undefined;

  const entries = new Set(
    (list?.rows ?? []).flatMap(r => `${r.Phone ?? ''}, ${r.Email ?? ''}`.split(', ')).map(contactKey),
  );
  const whole: Span = { from: 0, to: page.lines.length, linkFrom: 0, linkTo: page.links.length };
  const about = schema.length <= 2 ? schema.find(reachable) : undefined;
  const h1 = clean($('h1').first().text());
  const subject: Row = { ...readRow(page, whole, false), ...(isName(h1) ? { Name: h1 } : {}) };
  for (const [k, v] of Object.entries(about ?? {})) if (k !== 'Link') subject[k] ??= v;
  delete subject.Link;

  const all = readRow(page, whole, false, false);
  const org = schema.length <= 2 ? schema[0] : undefined;
  const titled = (meta.title ?? '').split(/\s+[|–—-]\s+|\s*[|»]\s*/).filter(isName);
  if (new URL(url).pathname !== '/') titled.reverse();
  const site: Row = { Name: siteName([org?.Name, meta.siteName, ...titled], url) };
  for (const k of OWN) {
    const value = org?.[k] || all[k];
    if (value) site[k] = value;
  }
  // People and branches in a list keep their own numbers; what is left is the site's.
  const theirs = (list?.contacts ?? 0) >= 3 ? entries : new Set<string>();
  for (const k of ['Phone', 'Email']) {
    const values = [org?.[k], all[k]].flatMap(v => (v ? v.split(', ') : []));
    site[k] = distinct(values.filter(v => v === org?.[k] || !theirs.has(contactKey(v))));
    if (!site[k]) delete site[k];
  }
  delete site.Website; // a link to someone else's site; its own address is known

  const contactPages = [
    ...new Map(
      page.links
        .filter(l => l.href && sameSite(l.href, url) && isPageUrl(l.href) && urlKey(l.href) !== urlKey(url))
        .filter(l => l.text.length <= 40 && CONTACT_PAGE.test(`${l.text} ${safeDecode(new URL(l.href).pathname)}`))
        .map(l => [urlKey(l.href), l.href] as const),
    ).values(),
  ].sort((a, b) => Number(/contact|reach|संपर्क|સંપર્ક/i.test(b)) - Number(/contact|reach|संपर्क|સંપર્ક/i.test(a)));

  return {
    list,
    total,
    subject,
    site,
    contactPages: contactPages.slice(0, 12),
    hidden: $('[data-cfemail], a[href*="/cdn-cgi/l/email-protection"]').length > 0,
    ...paging($, url),
  };
}

/** A PDF, Word file or plain text: every line that says how to reach someone is an entry. */
export function recordsText(text: string, url: string, title = ''): RecordsPage {
  const countries = countriesOf(url, '');
  const rows: Row[] = [];
  for (const raw of text.split('\n')) {
    const line = clean(raw.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[|*#]+/g, ' '));
    const phones = phonesIn(line, countries);
    const { emails } = findContacts(line, 10);
    if (!phones.length && !emails.length) continue;
    const left = clean(
      [...phones, ...emails].reduce(
        (s, v) => s.replace(new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), ' '),
        line,
      ),
    );
    rows.push({
      ...(phones.length ? { Phone: distinct(phones) } : {}),
      ...(emails.length ? { Email: distinct(emails) } : {}),
      ...(/\p{L}{2}/u.test(left) ? { Details: left.slice(0, 800) } : {}),
    });
  }
  const all = (key: string) => distinct(rows.flatMap(r => (r[key] ?? '').split(', ')).filter(Boolean));
  const site: Row = { Name: title || new URL(url).hostname };
  for (const key of ['Phone', 'Email']) if (all(key)) site[key] = all(key);
  return {
    list: rows.length >= 3 ? { rows, contacts: rows.length, shape: 'text' } : null,
    subject: site,
    site,
    hidden: false,
    contactPages: [],
    next: null,
    button: false,
  };
}

// ---- rows together ----------------------------------------------------------------------------

/** The values of a column one by one, each with what makes it the same as another: "+91 98…" and "098…" are one number. */
const valuesOf = (row: Row, key: string) =>
  (key === 'Address' ? [row[key] ?? ''] : (row[key] ?? '').split(', '))
    .filter(Boolean)
    .map(value => ({ value, same: ['Phone', 'Email'].includes(key) ? contactKey(value) : value.toLowerCase() }));

/** What the entries' own pages say in common is the site's, not theirs: a switchboard, a head office, an info@ address. */
export function sharedValues(subjects: Row[]): Set<string> {
  const count = new Map<string, number>();
  for (const s of subjects) {
    // Of other fields only long texts: "Full time" on two entries is true of both, a paragraph is a notice.
    const long = Object.values(s).filter(v => v.length > 80);
    for (const v of new Set([...long, ...OWN.flatMap(k => valuesOf(s, k)).map(v => v.same)])) {
      count.set(v, (count.get(v) ?? 0) + 1);
    }
  }
  return new Set([...count].filter(([, n]) => n > 1).map(([v]) => v));
}

/** Adds to an entry what its own page says, leaving out values in `shared`; what the list said stays. */
export function addDetails(row: Row, subject: Row, shared: Set<string>): void {
  for (const [key, value] of Object.entries(subject)) {
    if (key === 'Name' || key === 'Link') continue;
    const left = OWN.includes(key)
      ? valuesOf(subject, key)
          .filter(v => !shared.has(v.same))
          .map(v => v.value)
          .join(', ')
      : value;
    if (shared.has(value)) continue;
    if (left) row[key] ??= left;
  }
}

/**
 * Entries as one table: the shared columns first, then the site's own, most used first. A column that only few
 * entries have goes into Details with its name, so nothing is lost and the table stays readable.
 */
export function toGrid(rows: Row[]): { headers: string[]; rows: string[][] } {
  const count = new Map<string, number>();
  for (const r of rows) for (const k of Object.keys(r)) if (r[k]) count.set(k, (count.get(k) ?? 0) + 1);
  const own = [...count.keys()].filter(k => !STANDARD.includes(k) && !LAST.includes(k));
  const kept = own
    .filter(k => rows.length < 5 || count.get(k)! >= Math.max(2, rows.length * 0.15))
    .sort((a, b) => count.get(b)! - count.get(a)!);
  const shown = new Set(kept.slice(0, 25));
  const rare = own.filter(k => !shown.has(k));
  const headers = [
    ...STANDARD.filter(k => count.has(k)),
    ...own.filter(k => shown.has(k)),
    ...LAST.filter(k => count.has(k) || (k === 'Details' && rare.length)),
  ];
  return {
    headers,
    rows: rows.map(r => {
      const more = rare.filter(k => r[k]).map(k => `${k}: ${r[k]}`);
      return headers.map(h => (h === 'Details' ? [r.Details, ...more].filter(Boolean).join(' | ') : (r[h] ?? '')));
    }),
  };
}
