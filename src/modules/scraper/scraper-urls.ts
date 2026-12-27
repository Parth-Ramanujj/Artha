/** URL rules for the crawler: one form per page, robots.txt, sitemaps and path filters. No network here. */

const TRACKING_PARAM = /^(utm_\w+|fbclid|gclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|igshid|_ga|_gl|ref_src)$/i;
/** Files that are never a page worth reading. */
const SKIP_EXT =
  /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|mp4|webm|mov|avi|mkv|mp3|wav|ogg|m4a|zip|rar|7z|gz|tar|exe|dmg|apk|iso|css|js|mjs|map|json|woff2?|ttf|eot|otf|docx?|xlsx?|pptx?|pdf|csv)$/i;

/** An absolute http(s) URL without fragment or tracking parameters, query sorted; '' when it is not a web page. */
export function normalizeUrl(raw: string, base?: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim(), base);
  } catch {
    return '';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  u.hash = '';
  u.username = '';
  u.password = '';
  for (const key of [...u.searchParams.keys()]) if (TRACKING_PARAM.test(key)) u.searchParams.delete(key);
  u.searchParams.sort();
  return u.toString();
}

/** What a person typed ("example.com/pricing") as a full URL; '' when it cannot be one. */
export function toUrl(input: string): string {
  const text = input.trim();
  if (!text) return '';
  return normalizeUrl(/^https?:\/\//i.test(text) ? text : `https://${text}`);
}

/** Same page, whatever the scheme, "www.", trailing slash or index file: the crawler's "seen" key. */
export function urlKey(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/(index|default)\.(html?|php|aspx?)$/i, '/').replace(/\/+$/, '');
    return `${u.hostname.replace(/^www\./, '').toLowerCase()}${path}${u.search}`;
  } catch {
    return url;
  }
}

export function isPageUrl(url: string): boolean {
  try {
    return !SKIP_EXT.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** True when `url` is on the seed's site: same host ("www." ignored), or any subdomain when allowed. */
export function sameSite(url: string, seed: string, allowSubdomains = false): boolean {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
    const root = new URL(seed).hostname.replace(/^www\./, '').toLowerCase();
    return host === root || (allowSubdomains && host.endsWith(`.${root}`));
  } catch {
    return false;
  }
}

/** The registered name an address belongs to: "api.shop.co.in" and "www.shop.co.in" are both "shop.co.in". */
export function siteOf(url: string): string {
  try {
    const host = new URL(url).hostname;
    if (/^[\d.]+$|:/.test(host)) return host;
    return host
      .split('.')
      .slice(/\.(?:com?|net|org|gov|ac|edu|gob|nic)\.[a-z]{2}$/.test(host) ? -3 : -2)
      .join('.');
  } catch {
    return '';
  }
}

/** Counting visitors and showing ads: never the content, and often what keeps a page busy for ever. */
const TRACKERS =
  /(?:^|\.)(?:google-analytics\.com|googletagmanager\.com|googletagservices\.com|googlesyndication\.com|googleadservices\.com|doubleclick\.net|connect\.facebook\.net|static\.ads-twitter\.com|analytics\.twitter\.com|bat\.bing\.com|px\.ads\.linkedin\.com|snap\.licdn\.com|analytics\.tiktok\.com|sc-static\.net|ct\.pinterest\.com|hotjar\.(?:com|io)|clarity\.ms|mixpanel\.com|amplitude\.com|criteo\.(?:com|net)|taboola\.com|outbrain\.com|scorecardresearch\.com|quantserve\.com|adnxs\.com|rubiconproject\.com|pubmatic\.com|openx\.net|casalemedia\.com|amazon-adsystem\.com|moatads\.com|chartbeat\.(?:com|net)|nr-data\.net|fullstory\.com|mouseflow\.com|crazyegg\.com|appsflyer\.com|clevertap\.com|moengage\.com|webengage\.com)$/;

export function isTracker(url: string): boolean {
  try {
    return TRACKERS.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** What makes the last part of an address a file and not a name with a dot ("/v1.0", "/@john.doe"). */
const PAGE_FILE = /\/[^/]*\.(?:[sx]?html?|php\d?|aspx?|jspx?|cfm|cgi)$/i;

/** True when `url` is the seed's page or below it; a seed that is a file ("/docs/intro.html") means its folder. */
export function underPath(url: string, seed: string): boolean {
  const folder = new URL(seed).pathname.replace(PAGE_FILE, '').replace(/\/+$/, '');
  return `${new URL(url).pathname}/`.startsWith(`${folder}/`);
}

/** "/blog/*" style patterns ("*" = anything), matched from the start of the path. Not regex: no ReDoS. */
export function matchesPath(patterns: string[] | undefined, url: string): boolean {
  if (!patterns?.length) return false;
  let path: string;
  try {
    const u = new URL(url);
    path = u.pathname + u.search;
  } catch {
    return false;
  }
  return patterns.some(p => {
    const pattern = p.trim();
    if (!pattern) return false;
    const parts = (pattern.startsWith('/') || pattern.startsWith('*') ? pattern : `/${pattern}`).split('*');
    return wildcardMatch(parts, path, false);
  });
}

/** Pieces of a "*" pattern found in order; the first must start the text, the last must end it when `anchorEnd`. */
function wildcardMatch(parts: string[], text: string, anchorEnd: boolean): boolean {
  if (!text.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (let i = 1; i < parts.length; i++) {
    const last = i === parts.length - 1;
    if (last && anchorEnd) return text.length - parts[i].length >= at && text.endsWith(parts[i]);
    const found = text.indexOf(parts[i], at);
    if (found < 0) return false;
    at = found + parts[i].length;
  }
  return !anchorEnd || parts.length > 1 || text.length === at;
}

export interface Robots {
  allowed(url: string): boolean;
  /** Seconds the site asks to wait between requests, when it says so. */
  crawlDelay?: number;
  sitemaps: string[];
}

/**
 * robots.txt for one crawler name (falls back to the "*" group). The longest matching rule wins and
 * Allow wins a tie, as Google reads it; "*" and a closing "$" are understood.
 */
export function parseRobots(text: string, agent = 'openwa'): Robots {
  type Group = { agents: string[]; rules: { allow: boolean; path: string }[]; delay?: number };
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const line of text.split(/\r?\n/)) {
    const [rule] = line.split('#', 1);
    const colon = rule.indexOf(':');
    const key = rule.slice(0, Math.max(colon, 0)).trim().toLowerCase();
    if (!key) continue;
    const value = rule.slice(colon + 1).trim();
    if (key === 'sitemap') {
      if (value) sitemaps.push(value);
    } else if (key === 'user-agent') {
      if (!current || !lastWasAgent) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    } else if (current && (key === 'allow' || key === 'disallow')) {
      if (value) current.rules.push({ allow: key === 'allow', path: value });
    } else if (current && key === 'crawl-delay' && Number(value) > 0) {
      current.delay = Number(value);
    }
    lastWasAgent = false;
  }
  const named = groups.filter(g => g.agents.some(a => a !== '*' && agent.toLowerCase().includes(a)));
  const mine = named.length ? named : groups.filter(g => g.agents.includes('*'));
  const rules = mine.flatMap(g => g.rules);
  return {
    sitemaps,
    crawlDelay: mine.find(g => g.delay)?.delay,
    allowed(url: string): boolean {
      let path: string;
      try {
        const u = new URL(url);
        path = u.pathname + u.search;
      } catch {
        return false;
      }
      let best: { allow: boolean; len: number } | null = null;
      for (const r of rules) {
        const anchorEnd = r.path.endsWith('$');
        const parts = (anchorEnd ? r.path.slice(0, -1) : r.path).split('*');
        if (!wildcardMatch(parts, path, anchorEnd)) continue;
        const len = r.path.length;
        if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len };
      }
      return best ? best.allow : true;
    },
  };
}

/** The <loc> entries of a sitemap, and whether they are pages or more sitemaps (a sitemap index). */
export function parseSitemap(xml: string): { urls: string[]; sitemaps: string[] } {
  const locs = [...xml.matchAll(/<loc>((?:[^<]|<!\[CDATA\[)+)<\/loc>/gi)]
    .map(m =>
      m[1]
        .replace(/<!\[CDATA\[|\]\]>/gi, '')
        .trim()
        .replace(/&amp;/g, '&'),
    )
    .filter(Boolean);
  return /<sitemapindex[\s>]/i.test(xml) ? { urls: [], sitemaps: locs } : { urls: locs, sitemaps: [] };
}
