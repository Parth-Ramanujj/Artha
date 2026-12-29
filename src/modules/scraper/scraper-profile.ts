/**
 * One saved profile per pasted line of links. Websites are read by the "Any link" engine and link-in-bio
 * pages as one page; the social accounts found are kept as links only and are never read.
 * Nothing here is logged: a line, a name, a phone or an email is somebody's personal data.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { ScrapeJob } from './entities/scraper.entity';
import { AutoDeps, runAuto } from './scraper-auto';
import { pageParser } from './scraper-parse';
import { BuiltProfile, emptyProfile, mergeProfiles, ProfileData } from './scraper-profile-data';
import { linkKind, onPlatform, parseLine, ProfileLink, SHARED_SITES } from './scraper-profile-links';
import type { Row } from './scraper-records';
import { Robots, sameSite } from './scraper-urls';

const MAX_SITES = 3;
const MAX_HUBS = 3;
const LINE_TIMEOUT_MS = 4 * 60_000;

export interface LineResult {
  /** The line as pasted, cut to 200 characters. */
  line: string;
  status: 'new' | 'merged' | 'failed' | 'skipped';
  profileId?: string;
  name?: string;
  note: string;
}

export interface ProfileDeps extends AutoDeps {
  /** Stores what one line gave and says which profile it went into. */
  save: (built: BuiltProfile) => Promise<{ id: string; name: string; merged: boolean }>;
}

type Account = Extract<ProfileLink, { kind: 'account' }>;
type Source = Exclude<ProfileLink, Account>;

/** The values of a cell that holds several ("98250 11111, 079-2550 1234"). */
const cells = (row: Row | undefined, header: string) =>
  (row?.[header] ?? '')
    .split(', ')
    .map(v => v.trim())
    .filter(Boolean);

export async function runProfiles(
  job: ScrapeJob,
  lines: string[],
  signal: AbortSignal,
  deps: ProfileDeps,
): Promise<void> {
  const results: LineResult[] = [];
  const result = { lines: results, note: '' };
  job.result = result;
  job.found = lines.length;

  // A site's robots.txt is asked for once in a run, the engine's own reads included.
  const asked = new Map<string, Promise<Robots>>();
  const robots = (origin: string, s: AbortSignal) => {
    let rules = asked.get(origin);
    if (!rules) {
      rules = deps.robots(origin, s);
      asked.set(origin, rules);
      // An answer that came while stopping is "no rules": it must not stand for the next line.
      const forget = () => void asked.delete(origin);
      void rules.then(() => s.aborted && forget(), forget);
    }
    return rules;
  };

  for (const [i, line] of lines.entries()) {
    if (signal.aborted) break;
    job.progress = `Profile ${i + 1} of ${lines.length}`;
    const lineSignal = AbortSignal.any([signal, AbortSignal.timeout(LINE_TIMEOUT_MS)]);
    let built: LineResult | null;
    try {
      built = await buildLine(job, line, signal, lineSignal, { ...deps, robots });
    } catch (err) {
      if (signal.aborted) break;
      built = { line: line.slice(0, 200), status: 'failed', note: deps.reason(err) };
    }
    if (!built) break;
    results.push(built);
    if (built.status === 'new' || built.status === 'merged') job.done++;
    else job.failed++;
  }
  const left = lines.length - results.length;
  if (left > 0) {
    result.note = `Stopped: ${left} of ${lines.length} lines were not read. Paste them again to build them.`;
  }
}

/** The profile of one line; null when the whole job was stopped while it was read (nothing is saved then). */
async function buildLine(
  job: ScrapeJob,
  line: string,
  signal: AbortSignal,
  lineSignal: AbortSignal,
  deps: ProfileDeps,
): Promise<LineResult | null> {
  const shown = line.slice(0, 200);
  const { links, bad } = parseLine(line);
  if (!links.length) return { line: shown, status: 'skipped', note: 'No web address was found on this line.' };
  if (links.every(l => l.kind === 'account')) {
    return {
      line: shown,
      status: 'skipped',
      note: 'Only social links were given. Artha does not read social sites into a profile: put the website or the link-in-bio page on the same line.',
    };
  }

  let data = emptyProfile();
  /**
   * What makes a later build the same profile: the sources read here and the accounts the user wrote. An account
   * only found on a page never joins profiles: a web designer's Instagram sits in the footer of all its customers.
   */
  const keys = new Set<string>();
  const notes: string[] = [];

  const addAccount = (into: ProfileData, a: Account, from: string) => {
    into.accounts.push({ platform: a.platform, handle: a.handle, url: a.url, from });
    // A WhatsApp link is a phone number.
    if (a.platform === 'whatsapp' && /^\d{7,15}$/.test(a.handle)) into.phones.push({ value: `+${a.handle}`, from });
  };

  const readSource = async (link: Source): Promise<void> => {
    if (lineSignal.aborted) return;
    const most = link.kind === 'site' ? MAX_SITES : MAX_HUBS;
    if (data.sources.filter(s => s.kind === link.kind).length >= most) {
      notes.push(
        `${link.url} was left out: one profile reads at most ${MAX_SITES} websites and ${MAX_HUBS} link-in-bio pages.`,
      );
      return;
    }
    const refused = `${link.url} was not read: the site's robots.txt asks programs not to.`;
    const unread = (why: string) => void notes.push(`${link.url} could not be read (${why}).`);
    let rules = await deps.robots(new URL(link.url).origin, lineSignal);
    if (!rules.allowed(link.url)) return void notes.push(refused);
    const got = await deps.fetcher.fetch(link.url, {
      engine: 'auto',
      proxy: 'never',
      direct: true,
      signal: lineSignal,
    });
    // 'javascript' and 'empty' are guesses from how little text a page has, and a small link page has little:
    // such a page is read, and judged below by what it gave.
    if (!got.html || got.problem === 'gone' || got.problem === 'blocked' || got.problem === 'error') {
      return unread(got.problem ? deps.problemText(got.problem) : 'no page came back');
    }

    // Where the visit ended: a short link or a redirect can end on another site.
    if (onPlatform(got.url)) {
      // The address is kept as the account the user gave; nothing of the page that came back is read.
      const account = linkKind(got.url);
      if (account?.kind === 'account') {
        addAccount(data, account, 'given');
        keys.add(account.key);
      } else {
        notes.push(`${link.url} leads to a page of a social site that is not an account, so it was left out.`);
      }
      return;
    }
    const real = linkKind(got.url) ?? link;
    if (real.kind === 'account') return;
    if (real.kind === 'site' && SHARED_SITES.test(new URL(got.url).hostname)) {
      notes.push(
        `${link.url} is a page on a shared site (a directory, a shop, or a short link that did not open), not the business's own website, so it was not read.`,
      );
      return;
    }
    if (new URL(got.url).origin !== new URL(link.url).origin) {
      rules = await deps.robots(new URL(got.url).origin, lineSignal);
      if (!rules.allowed(got.url)) return void notes.push(refused);
    }
    if (keys.has(real.key)) return; // the same source twice on one line

    // parsePage for the links and the words about the page; recordsPage for the contact details. Not
    // parsePage's own `contacts`: on a page without white space between its tags it glues the next word to an email.
    const page = await pageParser.run('parsePage', got.html, got.url);
    const rec = await pageParser.run('recordsPage', got.html, got.url);
    const found = page.links.flatMap(l => {
      const kind = linkKind(l.url);
      return kind ? [{ link: kind, text: l.text.slice(0, 120) }] : [];
    });
    const title = page.title.slice(0, 200);
    const head = title.split(/\s+[|–—-]\s+/)[0].trim();
    const readAt = deps.savedNow().toISOString();
    /** What this page gives. It joins the profile only when it is worth keeping. */
    const part = emptyProfile();
    part.about = (page.metadata.description ?? '').slice(0, 500);

    if (real.kind === 'hub') {
      const from = got.url;
      part.sources.push({ key: real.key, kind: 'hub', url: got.url, title, pages: 1, readAt });
      // Not rec.site.Name: on a link page that is the name of the service.
      const name = rec.subject.Name || head;
      if (name) part.names.push({ value: name, from });
      for (const row of [rec.subject, rec.site]) {
        for (const value of cells(row, 'Phone')) part.phones.push({ value, from });
        for (const value of cells(row, 'Email')) part.emails.push({ value, from });
      }
      for (const { link: other, text } of found) {
        if (other.kind === 'account') addAccount(part, other, from);
        // Not the service's own pages (its help, its sign-up): those are on every profile it hosts.
        else if (!sameSite(other.url, got.url, true)) part.links.push({ url: other.url, text, from });
      }
    } else {
      const from = new URL(got.url).origin;
      // The same pause the engine keeps between two reads of one site.
      await sleep(Math.max(300, Math.min((rules.crawlDelay ?? 0) * 1000, 10_000)), undefined, {
        signal: lineSignal,
      }).catch(() => undefined);
      // The engine fills a job's counts and result: it gets a stand-in, so this job's own are not written over.
      const scratch = {
        id: job.id,
        businessId: job.businessId,
        found: 0,
        done: 0,
        failed: 0,
        progress: '',
        result: null,
      };
      try {
        if (!lineSignal.aborted) {
          await runAuto(scratch as unknown as ScrapeJob, { url: got.url, want: 'site' }, lineSignal, {
            ...deps,
            pages: undefined,
          });
        }
      } catch (err) {
        if (!lineSignal.aborted) part.notes.push(`${from}: ${deps.reason(err)}`);
      }
      const table = scratch.result as { headers?: string[]; rows?: string[][]; pages?: number; note?: string } | null;
      const rows = (table?.rows ?? []).map((cellsOf): Row =>
        Object.fromEntries<string>((table?.headers ?? []).map((h, i) => [h, cellsOf[i] ?? ''])),
      );
      part.sources.push({ key: real.key, kind: 'site', url: from, title, pages: table?.pages || 1, readAt });
      // The engine puts the site's own row first; it is the only one without a `Link`. No row: what this page says.
      const own = rows[0] && !rows[0].Link ? rows.shift() : undefined;
      const site = own ?? rec.site;
      const name = site.Name || page.metadata.siteName || (own ? '' : head);
      if (name) part.names.push({ value: name, from });
      for (const value of cells(site, 'Phone')) part.phones.push({ value, from });
      for (const value of cells(site, 'Email')) part.emails.push({ value, from });
      if (site.Address) part.addresses.push({ value: site.Address, from });
      for (const social of cells(site, 'Social')) {
        const account = linkKind(social);
        if (account?.kind === 'account') addAccount(part, account, from);
      }
      // Every other row is a person or a branch the site lists.
      for (const row of rows) {
        const details = Object.entries(row)
          .filter(([header, value]) => value && !/^(Name|Phone|Email|Link|Website|Social)$/.test(header))
          .map(([header, value]) => `${header}: ${value}`)
          .join(' | ')
          .slice(0, 500);
        part.people.push({
          name: row.Name ?? '',
          phones: cells(row, 'Phone').slice(0, 5),
          emails: cells(row, 'Email').slice(0, 5),
          details,
          from: row.Link && sameSite(row.Link, from) ? row.Link : from,
        });
      }
      part.keywords.push(
        ...(page.metadata.keywords ?? '')
          .split(',')
          .map(k => k.trim())
          .filter(k => k && k.length <= 60)
          .slice(0, 12),
      );
      if (table?.note) part.notes.push(table.note);
      // A website has hundreds of links: only its accounts and its link-in-bio pages are of use.
      for (const { link: other, text } of found) {
        if (other.kind === 'account') addAccount(part, other, from);
        else if (other.kind === 'hub') part.links.push({ url: other.url, text, from });
      }
    }

    // A link page that shows no link, or a page that did not render, leaves a title and nothing else: no profile.
    const gave = [part.phones, part.emails, part.addresses, part.accounts, part.links, part.people].some(l => l.length);
    if (!gave && (real.kind === 'hub' || got.problem)) {
      return unread(got.problem ? deps.problemText(got.problem) : 'no link or contact was found on it');
    }
    keys.add(real.key);
    notes.push(...part.notes);
    const about = data.about || part.about; // of the first page that says something
    data = { ...mergeProfiles(data, part), about };
  };

  for (const link of links) {
    if (link.kind !== 'account') continue;
    addAccount(data, link, 'given');
    keys.add(link.key);
  }
  for (const link of links) {
    if (link.kind === 'account') continue;
    try {
      await readSource(link);
    } catch (err) {
      if (!lineSignal.aborted) notes.push(`${link.url} could not be read (${deps.reason(err)}).`);
    }
  }
  if (signal.aborted) return null;

  const failed = !data.sources.length;
  if (failed && !notes.length) notes.push('Nothing could be read from these links.');
  if (bad.length) notes.push(`Left out (not a website, a link page or an account): ${bad.join(', ')}.`);
  if (lineSignal.aborted) notes.push('Stopped after 4 minutes: some pages of this line were not read.');
  const note = notes.join(' ').slice(0, 1000);
  if (failed) return { line: shown, status: 'failed', note };

  data.notes = notes;
  data = mergeProfiles(emptyProfile(), data); // each value once, and the limits
  const first = data.sources[0];
  const name = (data.names[0]?.value || first.title || first.key.replace(/^(site|hub):/, '')).slice(0, 200);
  const saved = await deps.save({ name, keys: [...keys], data });
  return { line: shown, status: saved.merged ? 'merged' : 'new', profileId: saved.id, name: saved.name, note };
}
