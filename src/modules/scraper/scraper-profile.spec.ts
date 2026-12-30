import type { ScrapeJob } from './entities/scraper.entity';
import type { Fetched, ScraperFetchService } from './scraper-fetch.service';
import { ParserName, parsers } from './scraper-parsers';
import { LineResult, ProfileDeps, runProfiles } from './scraper-profile';
import type { BuiltProfile } from './scraper-profile-data';
import { parseRobots } from './scraper-urls';

// The worker thread has its own spec; here the same parsers run in line.
jest.mock('./scraper-parse', () => ({
  pageParser: {
    run: (name: ParserName, ...args: unknown[]) =>
      Promise.resolve().then(() => (parsers[name] as (...a: unknown[]) => unknown)(...args)),
  },
}));
// The pauses between two reads of one site are not what is tested here.
jest.mock('node:timers/promises', () => ({ setTimeout: () => Promise.resolve() }));

const SITE = 'https://ravi-insurance.example.in';
const card = (name: string, phone: string) =>
  `<div class="card"><h3>${name}</h3><p>${phone}</p><p>${name.split(' ')[0].toLowerCase()}@ravi-insurance.example.in</p></div>`;
const home = (name = 'Ravi Insurance Services', footer = '') =>
  `<html lang="en"><head><title>${name} | Home</title><meta name="description" content="Life and health insurance advice in Ahmedabad"><meta name="keywords" content="insurance, LIC agent, health insurance"></head><body><header><h1>${name}</h1><nav><a href="/contact-us">Contact us</a></nav></header><main><p>We help families choose insurance.</p></main><footer><p>Call: 98250 11111</p><p>Email: hello@ravi-insurance.example.in</p><a href="https://www.instagram.com/ravi.insure/">Instagram</a><a href="https://www.facebook.com/raviinsure">Facebook</a>${footer}</footer></body></html>`;
const contact = `<html><head><title>Contact</title></head><body><h1>Contact us</h1><p>Phone: 079-2550 1234</p><p>Address: 12, Ashram Road, Ahmedabad 380009</p>${card('Kiran Shah', '98250 22222')}${card('Mira Patel', '98250 33333')}${card('Asha Dave', '98250 44444')}</body></html>`;
const site = (origin = SITE, name?: string) => ({ [`${origin}/`]: home(name), [`${origin}/contact-us`]: contact });
// As link-in-bio services send it: no white space between the tags.
const HUB = 'https://linktr.ee/raviinsure';
const hub = `<html lang="en"><head><title>Ravi Patel | Linktree</title><meta name="description" content="Insurance advisor in Ahmedabad."></head><body><div id="root"><header><h1>Ravi Patel</h1><h2>Insurance advisor in Ahmedabad</h2></header><main><p>ravi@ravi-insurance.example.in</p><a href="https://www.instagram.com/ravi.insure/"><p>Instagram</p></a><div><a href="https://wa.me/919876543210?text=Hi"><p>WhatsApp me</p></a></div><div><a href="${SITE}/"><p>My website</p></a></div></main><footer><a href="https://linktr.ee/s/about">About</a><a href="https://help.linktr.ee/en/">Help</a><a href="https://linktr.ee/">Join Ravi Patel on Linktree</a></footer></div></body></html>`;

type Web = Record<string, string | { to?: string; html: string; problem?: Fetched['problem'] }>;
/** Every address any test asked the fetcher for. */
const everAsked: string[] = [];

interface Over {
  robots?: Record<string, string>;
  save?: (profile: BuiltProfile, stop: () => void) => ReturnType<ProfileDeps['save']>;
  onFetch?: (url: string, stop: () => void) => void;
}

async function build(lines: string[], web: Web, over: Over = {}) {
  const asked: string[] = [];
  const built: BuiltProfile[] = [];
  const abort = new AbortController();
  const fetcher = {
    fetch: (url: string): Promise<Fetched> => {
      asked.push(url);
      everAsked.push(url);
      over.onFetch?.(url, () => abort.abort());
      const hit = web[url];
      const answer = typeof hit === 'object' ? hit : { html: hit, to: undefined, problem: undefined };
      const html = answer.html;
      return Promise.resolve({
        url: answer.to ?? url,
        status: html ? 200 : 404,
        html: html && html !== 'REFUSED' ? html : '',
        engine: 'http',
        problem: answer.problem ?? (html === 'REFUSED' ? 'blocked' : html ? null : 'gone'),
        tried: [],
      } as unknown as Fetched);
    },
    eachPagedHtml: () => Promise.reject(new Error('no browser here')),
  } as unknown as ScraperFetchService;
  const job = {
    id: 'j',
    businessId: 'b',
    done: 0,
    failed: 0,
    found: 0,
    progress: '',
    result: null,
  } as unknown as ScrapeJob;
  const save = jest.fn((profile: BuiltProfile) =>
    over.save
      ? over.save(profile, () => abort.abort())
      : Promise.resolve({ id: `p${built.length}`, name: profile.name, merged: false }),
  );
  await runProfiles(job, lines, abort.signal, {
    fetcher,
    robots: origin => Promise.resolve(parseRobots(over.robots?.[origin] ?? '')),
    savedNow: () => new Date('2026-12-29T10:00:00Z'),
    reason: err => (err as Error).message,
    problemText: problem => problem,
    save: profile => {
      built.push(profile);
      return save(profile);
    },
  });
  const result = job.result as { lines: LineResult[]; note: string };
  return { job, asked, built, save, lines: result.lines, note: result.note };
}

describe('runProfiles', () => {
  it('builds one profile from a website: its name, contacts, people and accounts, each with its source', async () => {
    const got = await build([SITE], site());
    expect(got.save).toHaveBeenCalledTimes(1);
    const { name, keys, data } = got.built[0];
    expect(name).toBe('Ravi Insurance Services');
    expect(keys).toEqual(['site:ravi-insurance.example.in']);
    expect(data.phones).toEqual([
      { value: '98250 11111', from: SITE },
      { value: '079-2550 1234', from: SITE },
    ]);
    expect(data.emails).toEqual([{ value: 'hello@ravi-insurance.example.in', from: SITE }]);
    expect(data.addresses).toEqual([{ value: '12, Ashram Road, Ahmedabad 380009', from: SITE }]);
    expect(data.accounts.map(a => [a.platform, a.handle, a.from])).toEqual([
      ['instagram', 'ravi.insure', SITE],
      ['facebook', 'raviinsure', SITE],
    ]);
    expect(data.about).toBe('Life and health insurance advice in Ahmedabad');
    expect(data.keywords).toEqual(['insurance', 'LIC agent', 'health insurance']);
    expect(data.sources).toEqual([
      expect.objectContaining({ key: 'site:ravi-insurance.example.in', kind: 'site', url: SITE, pages: 2 }),
    ]);
    // The people the site lists, each with the page they are on.
    expect(data.people.map(p => [p.name, p.phones, p.from])).toEqual([
      ['Kiran Shah', ['98250 22222'], `${SITE}/contact-us`],
      ['Mira Patel', ['98250 33333'], `${SITE}/contact-us`],
      ['Asha Dave', ['98250 44444'], `${SITE}/contact-us`],
    ]);
    expect(got.lines).toEqual([expect.objectContaining({ line: SITE, status: 'new', profileId: 'p1', name })]);
    expect(got.job).toMatchObject({ found: 1, done: 1, failed: 0 });
    expect(got.note).toBe('');
  });

  it('joins by the account the user wrote, never by one that was only found on a page', async () => {
    const got = await build([`${SITE} https://www.instagram.com/RaviOfficial`], site());
    const { keys, data } = got.built[0];
    expect(keys).toEqual(['instagram:raviofficial', 'site:ravi-insurance.example.in']);
    expect(data.accounts.find(a => a.handle === 'raviofficial')?.from).toBe('given');
    expect(data.accounts.find(a => a.handle === 'ravi.insure')?.from).toBe(SITE);
  });

  it('makes no profile from social links alone, and reads nothing', async () => {
    const got = await build(['https://www.instagram.com/ravi https://t.me/ravi_channel'], {});
    expect(got.lines).toEqual([
      expect.objectContaining({ status: 'skipped', note: expect.stringMatching(/social sites/) as string }),
    ]);
    expect(got.save).not.toHaveBeenCalled();
    expect(got.asked).toEqual([]);
    expect(got.job).toMatchObject({ done: 0, failed: 1 });
    expect((await build(['insurance agents'], {})).lines[0]).toMatchObject({
      status: 'skipped',
      note: 'No web address was found on this line.',
    });
  });

  it('reads a link-in-bio page: the person, the accounts as links, and the website only as a link', async () => {
    const got = await build([HUB], { [HUB]: hub });
    const { name, keys, data } = got.built[0];
    expect(name).toBe('Ravi Patel');
    expect(keys).toEqual(['hub:linktr.ee/raviinsure']);
    expect(data.sources).toEqual([expect.objectContaining({ kind: 'hub', url: HUB, pages: 1 })]);
    // No word of the next tag glued to it.
    expect(data.emails.map(e => e.value)).toEqual(['ravi@ravi-insurance.example.in']);
    expect(data.accounts.map(a => `${a.platform}:${a.handle}`)).toEqual([
      'instagram:ravi.insure',
      'whatsapp:919876543210',
    ]);
    expect(data.phones).toContainEqual({ value: '+919876543210', from: HUB });
    expect(data.links).toEqual([{ url: `${SITE}/`, text: 'My website', from: HUB }]);
    expect(got.asked).toEqual([HUB]);
  });

  it('reads a page on Google Sites as a link page, not as a shared site', async () => {
    const url = 'https://sites.google.com/view/ravi-insurance/home';
    const got = await build([url], { [url]: hub });
    expect(got.built[0].keys).toEqual(['hub:sites.google.com/view/ravi-insurance']);
  });

  it('does not read a site whose robots.txt forbids it', async () => {
    const got = await build([SITE], site(), { robots: { [SITE]: 'User-agent: *\nDisallow: /' } });
    expect(got.lines).toEqual([
      expect.objectContaining({
        status: 'failed',
        note: expect.stringMatching(/robots\.txt asks programs not to/) as string,
      }),
    ]);
    expect(got.asked).toEqual([]);
    expect(got.save).not.toHaveBeenCalled();
  });

  it('says which page could not be read, and still builds from the others', async () => {
    const blocked = 'https://blocked.example.in/';
    const alone = await build([blocked], { [blocked]: 'REFUSED' });
    expect(alone.lines[0]).toMatchObject({ status: 'failed', note: `${blocked} could not be read (blocked).` });
    const both = await build([`${blocked} ${SITE}`], { [blocked]: 'REFUSED', ...site() });
    expect(both.lines[0]).toMatchObject({ status: 'new' });
    expect(both.lines[0].note).toContain(`${blocked} could not be read (blocked).`);
    expect(both.built[0].keys).toEqual(['site:ravi-insurance.example.in']);
  });

  it('makes no profile from an error page, a page that did not render, or a link page without links', async () => {
    const down = 'https://down.example.in/';
    const shell = 'https://shell.example.in/';
    const bare = 'https://linktr.ee/nobody';
    const got = await build([down, shell, bare], {
      [down]: {
        html: '<html><head><title>500 Internal Server Error</title></head><body><h1>Server error</h1></body></html>',
        problem: 'error',
      },
      [shell]: {
        html: '<html><head><title>Loading…</title><script src="/app.js"></script></head><body><div id="root"></div></body></html>',
        problem: 'javascript',
      },
      [bare]: '<html><head><title>Nobody | Linktree</title></head><body><h1>Nobody</h1></body></html>',
    });
    expect(got.save).not.toHaveBeenCalled();
    expect(got.lines.map(l => [l.status, l.note])).toEqual([
      ['failed', `${down} could not be read (error).`],
      ['failed', `${shell} could not be read (javascript).`],
      ['failed', `${bare} could not be read (no link or contact was found on it).`],
    ]);
  });

  it('reads a small link page even when it looks like one that needs JavaScript', async () => {
    const got = await build([HUB], { [HUB]: { html: hub, problem: 'javascript' } });
    expect(got.lines[0]).toMatchObject({ status: 'new', name: 'Ravi Patel', note: '' });
    expect(got.built[0].data.accounts.map(a => a.platform)).toEqual(['instagram', 'whatsapp']);
  });

  it('does not take a page on a shared site for the business’s own website', async () => {
    const short = 'https://rb.gy/abc';
    const got = await build([short], { [short]: { to: 'https://www.justdial.com/Ahmedabad/Ravi', html: home() } });
    expect(got.lines[0]).toMatchObject({ status: 'failed', note: expect.stringMatching(/shared site/) as string });
    expect(got.save).not.toHaveBeenCalled();
  });

  it('keeps only the address when a link leads to a social site', async () => {
    const page = '<html><body><h1>Ravi</h1><p>98250 77777</p><p>secret@instagram-page.in</p></body></html>';
    const account = 'https://bit.ly/ravi-ig';
    const got = await build([`${account} ${SITE}`], {
      [account]: { to: 'https://www.instagram.com/ravi/', html: page },
      ...site(),
    });
    const { keys, data } = got.built[0];
    expect(keys).toEqual(['instagram:ravi', 'site:ravi-insurance.example.in']);
    expect(data.accounts[0]).toMatchObject({ platform: 'instagram', handle: 'ravi', from: 'given' });
    expect(JSON.stringify(data)).not.toMatch(/98250 77777|secret@instagram-page/);

    const post = 'https://bit.ly/ravi-post';
    const other = await build([`${post} ${SITE}`], {
      [post]: { to: 'https://www.instagram.com/p/Cabc123/', html: page },
      ...site(),
    });
    expect(other.built[0].keys).toEqual(['site:ravi-insurance.example.in']);
    expect(other.built[0].data.accounts.map(a => a.handle)).toEqual(['ravi.insure', 'raviinsure']);
    expect(JSON.stringify(other.built[0].data)).not.toMatch(/98250 77777|secret@instagram-page/);
    expect(other.lines[0].note).toMatch(/leads to a page of a social site that is not an account/);
  });

  it('reads at most three websites for one profile', async () => {
    const origins = [1, 2, 3, 4].map(i => `https://site${i}.example.in`);
    const got = await build(
      [origins.join(' ')],
      Object.assign({}, ...origins.map(o => site(o, `Site of ${o.slice(8, 13)}`))) as Web,
    );
    expect(got.built[0].data.sources.map(s => s.url)).toEqual(origins.slice(0, 3));
    expect(got.lines[0].note).toMatch(/site4\.example\.in\/ was left out: one profile reads at most 3 websites/);
    expect(got.asked.some(url => url.includes('site4'))).toBe(false);
  });

  it('stops between two lines when the job is stopped, and says how many lines are left', async () => {
    const second = 'https://kiran-advisors.example.in';
    const got = await build(
      [SITE, second],
      { ...site(), ...site(second) },
      {
        save: (profile, stop) => {
          stop();
          return Promise.resolve({ id: 'p1', name: profile.name, merged: false });
        },
      },
    );
    expect(got.lines.map(l => l.status)).toEqual(['new']);
    expect(got.note).toBe('Stopped: 1 of 2 lines were not read. Paste them again to build them.');
    expect(got.asked.some(url => url.includes('kiran'))).toBe(false);
  });

  it('saves nothing of a line that was being read when the job was stopped', async () => {
    const got = await build([SITE, 'https://kiran-advisors.example.in'], site(), {
      onFetch: (url, stop) => url.endsWith('/contact-us') && stop(),
    });
    expect(got.save).not.toHaveBeenCalled();
    expect(got.lines).toEqual([]);
    expect(got.note).toBe('Stopped: 2 of 2 lines were not read. Paste them again to build them.');
  });

  it('goes on with the next line when one line cannot be saved', async () => {
    const second = 'https://kiran-advisors.example.in';
    let calls = 0;
    const got = await build(
      [SITE, second],
      { ...site(), ...site(second, 'Kiran Advisors') },
      {
        save: profile =>
          calls++
            ? Promise.resolve({ id: 'p2', name: profile.name, merged: true })
            : Promise.reject(new Error('the store is not reachable')),
      },
    );
    expect(got.lines.map(l => [l.status, l.name ?? l.note])).toEqual([
      ['failed', 'the store is not reachable'],
      ['merged', 'Kiran Advisors'],
    ]);
    expect(got.job).toMatchObject({ found: 2, done: 1, failed: 1 });
  });

  it('never asked for an address on a social platform, in any of the cases above', () => {
    expect(everAsked.length).toBeGreaterThan(10);
    // Written out here, not taken from the code under test. sites.google.com is a site builder, not Google Maps.
    const platform =
      /^https?:\/\/(([^/]+\.)?(instagram\.com|facebook\.com|youtube\.com|youtu\.be|x\.com|twitter\.com|t\.me|threads\.com|threads\.net|linkedin\.com|wa\.me|whatsapp\.com|g\.page|goo\.gl)\/|(www\.|maps\.)?google\.[a-z.]+\/maps)/i;
    expect(everAsked.filter(url => platform.test(url))).toEqual([]);
  });
});
