/**
 * Pure building blocks of the weekly/monthly Instagram report: the numbers, the check that an AI-written
 * text uses only those numbers, a no-AI fallback text, and the HTML. No I/O here, so all of it is testable.
 */
import { engagementRate, type Metrics } from './social-analytics.service';

export type ReportPeriod = 'week' | 'month';
export type ReportLanguage = 'gu' | 'en';

export interface DayRow {
  date: string;
  followersCount: number | null;
  metrics: Metrics;
}
export interface PostRow {
  productType: string;
  caption: string | null;
  permalink: string | null;
  postedAt: Date;
  metrics: Metrics;
}
export interface Kpi {
  key: string;
  current: number | null;
  previous: number | null;
  /** % change vs the previous period, one decimal; null when either side is unknown or previous is 0. */
  changePct: number | null;
}
export interface TopPost {
  caption: string;
  permalink: string | null;
  productType: string;
  date: string;
  value: number;
}
export interface ReportData {
  period: ReportPeriod;
  start: string;
  end: string;
  previousStart: string;
  previousEnd: string;
  kpis: Kpi[];
  top: Record<'likes' | 'shares' | 'follows' | 'saved' | 'reach', TopPost[]>;
  byType: { productType: string; posts: number; avgEngagementRate: number | null }[];
  bestType: string | null;
  bestDay: { weekday: string; posts: number; avgEngagementRate: number } | null;
  bestHour: { hour: number; posts: number; avgEngagementRate: number } | null;
}

const DAY_MS = 24 * 60 * 60_000;
const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

/** YYYY-MM-DD of an instant in a time zone. */
export const localDate = (at: Date, tz: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

export const localParts = (at: Date, tz: string) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'long',
    hour: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(at);
  return {
    weekday: parts.find(p => p.type === 'weekday')?.value ?? '',
    hour: Number(parts.find(p => p.type === 'hour')?.value ?? 0),
  };
};

export const shift = (ymd: string, days: number): string =>
  new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** The last complete Monday–Sunday week or calendar month before `now`, plus the one before it. */
export function lastFullPeriod(period: ReportPeriod, now: Date, tz: string) {
  const today = localDate(now, tz);
  if (period === 'week') {
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 = Sunday
    const end = shift(today, -(dow === 0 ? 7 : dow));
    const start = shift(end, -6);
    return { start, end, previousStart: shift(start, -7), previousEnd: shift(start, -1) };
  }
  const [y, m] = today.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
  const end = shift(`${today.slice(0, 7)}-01`, -1);
  const previousStart = new Date(Date.UTC(y, m - 3, 1)).toISOString().slice(0, 10);
  return { start, end, previousStart, previousEnd: shift(start, -1) };
}

const sum = (rows: DayRow[], key: string): number | null => {
  const values = rows.map(r => r.metrics[key]).filter((v): v is number => typeof v === 'number');
  return values.length ? values.reduce((a, b) => a + b, 0) : null;
};
const avg = (values: (number | null)[]): number | null => {
  const known = values.filter((v): v is number => typeof v === 'number');
  return known.length ? round(known.reduce((a, b) => a + b, 0) / known.length, 2) : null;
};

/** Builds the report numbers from stored daily stats and post insights. */
export function buildReportData(input: {
  period: ReportPeriod;
  range: ReturnType<typeof lastFullPeriod>;
  days: DayRow[];
  posts: PostRow[];
  /** Posts of the last 90 days, for the best day and hour. */
  history: PostRow[];
  tz: string;
}): ReportData {
  const { range, tz } = input;
  const inRange = (d: string, a: string, b: string) => d >= a && d <= b;
  const cur = input.days.filter(d => inRange(d.date, range.start, range.end));
  const prev = input.days.filter(d => inRange(d.date, range.previousStart, range.previousEnd));
  const postsIn = (a: string, b: string) => input.posts.filter(p => inRange(localDate(p.postedAt, tz), a, b));
  const curPosts = postsIn(range.start, range.end);
  const prevPosts = postsIn(range.previousStart, range.previousEnd);

  const followers = (rows: DayRow[]) =>
    [...rows].reverse().find(r => typeof r.followersCount === 'number')?.followersCount ?? null;
  const growth = (rows: DayRow[]) => {
    const known = rows.filter(r => typeof r.followersCount === 'number');
    return known.length >= 2 ? known.at(-1)!.followersCount! - known[0].followersCount! : null;
  };
  const kpi = (key: string, current: number | null, previous: number | null): Kpi => ({
    key,
    current,
    previous,
    changePct: current !== null && previous ? round(((current - previous) / Math.abs(previous)) * 100, 1) : null,
  });
  const kpis = [
    kpi('followers', followers(cur), followers(prev)),
    kpi('followerGrowth', growth(cur), growth(prev)),
    kpi('reach', sum(cur, 'reach'), sum(prev, 'reach')),
    kpi('views', sum(cur, 'views'), sum(prev, 'views')),
    kpi('interactions', sum(cur, 'total_interactions'), sum(prev, 'total_interactions')),
    kpi('accountsEngaged', sum(cur, 'accounts_engaged'), sum(prev, 'accounts_engaged')),
    kpi('posts', curPosts.length, prevPosts.length),
    kpi(
      'avgEngagementRate',
      avg(curPosts.map(p => engagementRate(p.metrics))),
      avg(prevPosts.map(p => engagementRate(p.metrics))),
    ),
  ];

  const topBy = (key: string): TopPost[] =>
    curPosts
      .filter(p => typeof p.metrics[key] === 'number')
      .sort((a, b) => (b.metrics[key] as number) - (a.metrics[key] as number))
      .slice(0, 5)
      .map(p => ({
        caption: (p.caption ?? '').replace(/\s+/g, ' ').slice(0, 60),
        permalink: p.permalink,
        productType: p.productType,
        date: localDate(p.postedAt, tz),
        value: p.metrics[key] as number,
      }));

  const byType = ['FEED', 'REELS', 'STORY']
    .map(productType => {
      const list = curPosts.filter(p => p.productType === productType);
      return { productType, posts: list.length, avgEngagementRate: avg(list.map(p => engagementRate(p.metrics))) };
    })
    .filter(t => t.posts > 0);
  const ranked = byType
    .filter(t => t.avgEngagementRate !== null)
    .sort((a, b) => b.avgEngagementRate! - a.avgEngagementRate!);

  // Best slot from the account's own history: average engagement rate, at least 2 posts in the slot.
  const best = <K extends string | number>(keyOf: (p: PostRow) => K) => {
    const groups = new Map<K, number[]>();
    for (const p of input.history.filter(h => h.productType !== 'STORY')) {
      const rate = engagementRate(p.metrics);
      if (rate === null) continue;
      groups.set(keyOf(p), [...(groups.get(keyOf(p)) ?? []), rate]);
    }
    return [...groups.entries()]
      .filter(([, rates]) => rates.length >= 2)
      .map(([key, rates]) => ({ key, posts: rates.length, avgEngagementRate: avg(rates)! }))
      .sort((a, b) => b.avgEngagementRate - a.avgEngagementRate)[0];
  };
  const day = best(p => localParts(p.postedAt, tz).weekday);
  const hour = best(p => localParts(p.postedAt, tz).hour);

  return {
    period: input.period,
    ...range,
    kpis,
    top: {
      likes: topBy('likes'),
      shares: topBy('shares'),
      follows: topBy('follows'),
      saved: topBy('saved'),
      reach: topBy('reach'),
    },
    byType,
    bestType: ranked[0]?.productType ?? null,
    bestDay: day ? { weekday: day.key, posts: day.posts, avgEngagementRate: day.avgEngagementRate } : null,
    bestHour: hour ? { hour: hour.key, posts: hour.posts, avgEngagementRate: hour.avgEngagementRate } : null,
  };
}

/** Every number that appears anywhere in the data, including inside dates and captions. */
function allowedNumbers(data: unknown, out = new Set<number>()): Set<number> {
  if (typeof data === 'number') {
    out.add(data);
    out.add(Math.abs(data));
  } else if (typeof data === 'string') {
    for (const n of data.match(/\d+(?:\.\d+)?/g) ?? []) out.add(Number(n));
  } else if (Array.isArray(data)) {
    data.forEach(d => allowedNumbers(d, out));
  } else if (data && typeof data === 'object') {
    Object.values(data).forEach(v => allowedNumbers(v, out));
  }
  return out;
}

/**
 * Numbers in `text` that are not in `data`. A number written with d decimals matches a data value rounded
 * to d decimals, so "12.5%" matches 12.47; thousands separators ("1,500", Indian "1,50,000") are read out.
 */
export function unknownNumbers(text: string, data: unknown): string[] {
  const allowed = [...allowedNumbers(data)];
  const bad: string[] = [];
  for (const raw of text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []) {
    const clean = raw.replace(/,(?=\d)/g, '').replace(/,$/, '');
    const decimals = clean.includes('.') ? clean.split('.')[1].length : 0;
    const value = Number(clean);
    if (!allowed.some(a => round(a, decimals) === value)) bad.push(raw.replace(/,$/, ''));
  }
  return bad;
}

const LABELS: Record<ReportLanguage, Record<string, string>> = {
  en: {
    followers: 'Followers',
    followerGrowth: 'New followers',
    reach: 'Reach',
    views: 'Views',
    interactions: 'Interactions',
    accountsEngaged: 'Accounts engaged',
    posts: 'Posts',
    avgEngagementRate: 'Avg. engagement rate %',
    week: 'Weekly',
    month: 'Monthly',
    title: 'Instagram report',
    kpi: 'Numbers',
    now: 'This period',
    before: 'Previous period',
    change: 'Change',
    top: 'Top 5 posts by',
    likes: 'likes',
    shares: 'shares',
    follows: 'follows',
    saved: 'saves',
    bestType: 'Best content type',
    bestTime: 'Best time to post (your own data)',
    summary: 'Summary',
    none: 'Not enough data yet',
  },
  gu: {
    followers: 'Followers',
    followerGrowth: 'Nava followers',
    reach: 'Reach (ketla loko e joyu)',
    views: 'Views',
    interactions: 'Interactions',
    accountsEngaged: 'Engage thaya accounts',
    posts: 'Posts',
    avgEngagementRate: 'Sarasari engagement rate %',
    week: 'Saptahik',
    month: 'Masik',
    title: 'Instagram report',
    kpi: 'Aankda',
    now: 'Aa vakhte',
    before: 'Pachhla vakhte',
    change: 'Fer-far',
    top: 'Top 5 post',
    likes: 'likes',
    shares: 'shares',
    follows: 'follows',
    saved: 'saves',
    bestType: 'Saru chalelu content',
    bestTime: 'Post karvano saro samay (tamara data mujab)',
    summary: 'Saransh',
    none: 'Haji puratu data nathi',
  },
};

const fmt = (n: number | null): string => (n === null ? '—' : n.toLocaleString('en-IN'));

/** The report text without AI: plain sentences built from the same numbers. */
export function templateNarrative(data: ReportData, lang: ReportLanguage): string {
  const k = Object.fromEntries(data.kpis.map(x => [x.key, x]));
  const change = (x: Kpi) => (x.changePct === null ? '' : ` (${x.changePct > 0 ? '+' : ''}${x.changePct}%)`);
  const lines: string[] = [];
  if (lang === 'gu') {
    if (k.followers.current !== null) lines.push(`Atyare ${fmt(k.followers.current)} followers chhe.`);
    if (k.reach.current !== null) lines.push(`Aa vakhte reach ${fmt(k.reach.current)} hatu${change(k.reach)}.`);
    if (k.interactions.current !== null)
      lines.push(`Kul interactions ${fmt(k.interactions.current)}${change(k.interactions)}.`);
    lines.push(`Aa vakhte ${fmt(k.posts.current)} post mukayi.`);
    if (data.bestType) lines.push(`Sauthi saru ${data.bestType} content chalyu.`);
    if (data.bestDay) lines.push(`${data.bestDay.weekday} na divase mukeli post vadhare chale chhe.`);
  } else {
    if (k.followers.current !== null) lines.push(`The account has ${fmt(k.followers.current)} followers.`);
    if (k.reach.current !== null) lines.push(`Reach this period was ${fmt(k.reach.current)}${change(k.reach)}.`);
    if (k.interactions.current !== null)
      lines.push(`Total interactions were ${fmt(k.interactions.current)}${change(k.interactions)}.`);
    lines.push(`${fmt(k.posts.current)} posts went out this period.`);
    if (data.bestType) lines.push(`${data.bestType} content did best.`);
    if (data.bestDay) lines.push(`Posts on ${data.bestDay.weekday} do best.`);
  }
  return lines.join(' ');
}

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** A self-contained HTML page (inline CSS), used for the email body, the dashboard view and the PDF. */
export function renderReportHtml(
  data: ReportData,
  narrative: string,
  accountName: string,
  lang: ReportLanguage,
): string {
  const L = LABELS[lang];
  const kpiRows = data.kpis
    .map(
      x =>
        `<tr><td>${esc(L[x.key] ?? x.key)}</td><td>${fmt(x.current)}</td><td>${fmt(x.previous)}</td><td>${
          x.changePct === null ? '—' : `${x.changePct > 0 ? '+' : ''}${x.changePct}%`
        }</td></tr>`,
    )
    .join('');
  const top = (['likes', 'shares', 'follows', 'saved', 'reach'] as const)
    .map(key => {
      const rows = data.top[key];
      if (!rows.length) return '';
      const items = rows
        .map(
          p =>
            `<tr><td>${p.permalink ? `<a href="${esc(p.permalink)}">${esc(p.caption || p.productType)}</a>` : esc(p.caption || p.productType)}</td><td>${esc(p.productType)}</td><td>${esc(p.date)}</td><td>${fmt(p.value)}</td></tr>`,
        )
        .join('');
      return `<h3>${esc(L.top)}: ${esc(L[key] ?? key)}</h3><table>${items}</table>`;
    })
    .join('');
  const bestTime = [
    data.bestDay
      ? `${esc(data.bestDay.weekday)} (${data.bestDay.avgEngagementRate}%, ${data.bestDay.posts} posts)`
      : '',
    data.bestHour ? `${data.bestHour.hour}:00 (${data.bestHour.avgEngagementRate}%, ${data.bestHour.posts} posts)` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return `<!DOCTYPE html><html lang="${lang === 'gu' ? 'gu-Latn' : 'en'}"><head><meta charset="utf-8"><title>${esc(L.title)}</title>
<style>body{font-family:Arial,Helvetica,sans-serif;color:#1f2937;max-width:760px;margin:24px auto;padding:0 16px;line-height:1.5}
h1{font-size:22px;margin:0}h2{font-size:17px;margin-top:28px}h3{font-size:14px;margin:18px 0 6px}
table{border-collapse:collapse;width:100%;font-size:13px}td,th{border-bottom:1px solid #e5e7eb;padding:6px 8px;text-align:left}
th{color:#6b7280;font-weight:600}.muted{color:#6b7280;font-size:13px}.summary{background:#f9fafb;border-radius:8px;padding:12px 16px}</style></head>
<body><h1>${esc(L[data.period])} ${esc(L.title)}: ${esc(accountName)}</h1>
<p class="muted">${esc(data.start)} – ${esc(data.end)} · ${esc(L.before)}: ${esc(data.previousStart)} – ${esc(data.previousEnd)}</p>
<h2>${esc(L.summary)}</h2><div class="summary">${esc(narrative).replace(/\n/g, '<br>')}</div>
<h2>${esc(L.kpi)}</h2><table><tr><th></th><th>${esc(L.now)}</th><th>${esc(L.before)}</th><th>${esc(L.change)}</th></tr>${kpiRows}</table>
<h2>${esc(L.bestType)}</h2><p>${
    data.byType.length
      ? data.byType.map(t => `${esc(t.productType)}: ${t.posts} posts, ${t.avgEngagementRate ?? '—'}%`).join(' · ')
      : esc(L.none)
  }</p>
<h2>${esc(L.bestTime)}</h2><p>${bestTime || esc(L.none)}</p>
${top}
</body></html>`;
}
