/**
 * Web and social search without an API key, through Exa's free hosted MCP endpoint. A platform is
 * searched the way agent-reach (MIT, Panniantong) does it for a channel with no login: the query
 * scoped with `site:` to that platform's public pages, and hits outside the scope dropped.
 */

export const WEB_PLATFORMS = ['web', 'linkedin', 'instagram', 'facebook', 'x', 'reddit'] as const;
export type WebPlatform = (typeof WEB_PLATFORMS)[number];

const SCOPES: Record<WebPlatform, string[]> = {
  web: [],
  linkedin: ['linkedin.com/company/', 'linkedin.com/in/'],
  instagram: ['instagram.com/'],
  facebook: ['facebook.com/'],
  x: ['x.com/', 'twitter.com/'],
  reddit: ['reddit.com/r/'],
};

export interface WebHit {
  title: string;
  url: string;
  publishedAt: string;
  /** The page text Exa returns (highlights), trimmed. */
  snippet: string;
  phones: string[];
  emails: string[];
}

const EXA_MCP = 'https://mcp.exa.ai/mcp';
const HEADER = /^(Title|URL|Published|Author):\s*(.*)$/;
const LIMIT_WORDS = /\b429\b|rate[ _-]?limit|too many requests|\bquota\b|credits?/i;
const SNIPPET_CHARS = 1_500;

/** Splits Exa's `Title: / URL: / Published: / Author:` blocks into hits (agent-reach's parser). */
export function parseExaText(text: string): Omit<WebHit, 'phones' | 'emails'>[] {
  const out: Omit<WebHit, 'phones' | 'emails'>[] = [];
  for (const raw of `\n${text.trim()}`.split(/\n(?=Title: )/)) {
    const block = raw.trim();
    if (!block.startsWith('Title:')) continue;
    const lines = block.split('\n');
    const fields: Record<string, string> = {};
    // A post's title can run over several lines: its first is kept, the text itself follows below.
    const urlAt = lines.findIndex(l => l.startsWith('URL:'));
    if (urlAt > 1) lines.splice(1, urlAt - 1);
    let i = 0;
    while (i < lines.length) {
      const m = HEADER.exec(lines[i]);
      if (!m) break;
      fields[m[1].toLowerCase()] = m[2].trim() === 'N/A' ? '' : m[2].trim();
      i++;
    }
    const body = lines
      .slice(i)
      .filter(l => !['Highlights:', 'Text:', '---'].includes(l.trim()))
      .join('\n')
      .trim();
    out.push({
      title: fields.title ?? '',
      url: fields.url ?? '',
      publishedAt: fields.published ?? '',
      snippet: body.slice(0, SNIPPET_CHARS),
    });
  }
  return out;
}

export function scopedQuery(query: string, platform: WebPlatform): string {
  const scopes = SCOPES[platform];
  return scopes.length ? `(${query}) (${scopes.map(s => `site:${s}`).join(' OR ')})` : query;
}

export function inScope(url: string, platform: WebPlatform): boolean {
  const scopes = SCOPES[platform];
  if (!scopes.length) return true;
  let host: string;
  let path: string;
  try {
    const u = new URL(url);
    host = u.hostname.toLowerCase();
    path = u.pathname;
  } catch {
    return false;
  }
  return scopes.some(scope => {
    const [domain, ...rest] = scope.split('/');
    const prefix = `/${rest.join('/')}`;
    return (host === domain || host.endsWith(`.${domain}`)) && path.startsWith(prefix);
  });
}

/** Phone numbers and email addresses written in a hit's text, so a hit can become a prospect. */
export function findContacts(text: string, max = 3): { phones: string[]; emails: string[] } {
  const phones = new Set<string>();
  // "+91 98250 12345", "+44 20 7946 0958", or an Indian mobile written without the country code.
  for (const m of text.matchAll(/\+\d{1,3}[\s-]?\d[\d\s-]{6,13}\d|(?<![\d+])[6-9]\d{4}[\s-]?\d{5}(?!\d)/g)) {
    phones.add(m[0].replace(/[\s-]+/g, ' ').trim());
  }
  const emails = new Set<string>();
  for (const m of text.matchAll(/[\w.+-]{1,64}@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,24}/gi)) {
    const e = m[0].toLowerCase();
    if (!/\.(png|jpe?g|gif|webp|svg)$/.test(e) && !/^(noreply|no-reply|example)@/.test(e)) emails.add(e);
  }
  return { phones: [...phones].slice(0, max), emails: [...emails].slice(0, max) };
}

/**
 * India only: a hit must name the place asked for (any comma-separated part, "Bopal, Ahmedabad"), or
 * India when no place is given. Exa has no country setting, so this is checked on the hit's own text.
 */
export function inPlace(hit: Pick<WebHit, 'title' | 'snippet' | 'url'>, place: string): boolean {
  const text = `${hit.title}\n${hit.snippet}\n${hit.url}`;
  const words = place
    .split(',')
    .map(w => w.trim())
    .filter(w => w.length >= 3);
  if (!words.length) {
    let host = '';
    try {
      host = new URL(hit.url).hostname;
    } catch {
      /* no host: judged on the text alone */
    }
    return /\bindia\b|\+91/i.test(text) || host.endsWith('.in');
  }
  return words.some(w => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text));
}

export async function webSearch(query: string, platform: WebPlatform, limit = 40, place = ''): Promise<WebHit[]> {
  const where = place.trim() ? `${place.trim()}, India` : 'India';
  const hits = await exaSearch(
    scopedQuery(`${query} in ${where}`, platform),
    `Pages of people or businesses located in ${where}. Exclude anything outside India.`,
  );
  return (
    hits
      // Hits become links in the dashboard: only plain web addresses.
      .filter(h => /^https?:\/\//i.test(h.url) && inScope(h.url, platform) && inPlace(h, place))
      .slice(0, limit)
      .map(h => {
        const { phones, emails } = findContacts(`${h.title}\n${h.snippet}`);
        // India only: a number with another country code is not one to message.
        return { ...h, phones: phones.filter(p => !p.startsWith('+') || p.startsWith('+91')), emails };
      })
  );
}

/** The free search has no allowance left for this server's address, or the key has none. */
export class SearchLimitError extends Error {
  constructor() {
    super('The free web search is busy or out of its daily allowance. Try again in a while.');
  }
}

/**
 * One Exa search, anywhere in the world; the hits as Exa gives them. Without a key first: that costs nothing, but a
 * few searches use it up. Then with EXA_API_KEY, asking only for `enough` hits, because each one is billed.
 */
export async function exaSearch(
  query: string,
  objective?: string,
  enough = 30,
): Promise<Omit<WebHit, 'phones' | 'emails'>[]> {
  const key = process.env.EXA_API_KEY?.trim();
  try {
    return await askExa(query, objective, 100);
  } catch (err) {
    if (!key || !(err instanceof SearchLimitError)) throw err;
    return askExa(query, objective, enough, key);
  }
}

async function askExa(query: string, objective: string | undefined, numResults: number, key?: string) {
  const res = await fetch(EXA_MCP, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(key ? { 'x-api-key': key } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'web_search_exa',
        arguments: { query, numResults, ...(objective ? { objective } : {}) },
      },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const raw = await res.text();
  if (res.status === 429 || (!res.ok && LIMIT_WORDS.test(raw))) throw new SearchLimitError();
  if (!res.ok) throw new Error(`Web search failed (HTTP ${res.status}).`);
  const payloads = raw.split('\n').filter(l => l.startsWith('data:'));
  let msg: {
    error?: { message?: string; code?: number };
    result?: { isError?: boolean; content?: { type: string; text?: string }[]; _meta?: Record<string, unknown> };
  };
  try {
    msg = JSON.parse(payloads.length ? payloads[payloads.length - 1].slice(5) : raw) as typeof msg;
  } catch {
    throw new Error('Web search sent an answer that could not be read.');
  }
  // Not an error to Exa: a normal answer whose text asks for a sign-in.
  if (msg.result?._meta?.['ai.exa/rateLimited']) throw new SearchLimitError();
  const text = (msg.result?.content ?? [])
    .filter(c => c.type === 'text')
    .map(c => c.text ?? '')
    .join('\n');
  if (msg.error || msg.result?.isError) {
    const why = msg.error?.message ?? text;
    if (msg.error?.code === 429 || LIMIT_WORDS.test(why)) throw new SearchLimitError();
    throw new Error(`Web search failed: ${why.slice(0, 200)}`);
  }
  return parseExaText(text);
}
