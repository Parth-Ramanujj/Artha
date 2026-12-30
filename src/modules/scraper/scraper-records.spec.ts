import type { Repository } from 'typeorm';
import type { ScrapeJob, ScrapePage } from './entities/scraper.entity';
import { AutoDeps, ownTab, runAuto } from './scraper-auto';
import type { Fetched, ScraperFetchService } from './scraper-fetch.service';
import { ParserName, parsers } from './scraper-parsers';
import { addDetails, recordsPage, recordsText, Row, sharedValues, toGrid } from './scraper-records';
import { parseRobots } from './scraper-urls';

// The worker thread has its own spec; here the same parsers run in line.
jest.mock('./scraper-parse', () => ({
  pageParser: {
    run: (name: ParserName, ...args: unknown[]) =>
      Promise.resolve().then(() => (parsers[name] as (...a: unknown[]) => unknown)(...args)),
  },
}));

const SITE = 'https://members.example.in';
const page = (body: string, head = '') => `<html><head><title>Members</title>${head}</head><body>${body}</body></html>`;
const rowsOf = (body: string, url = `${SITE}/list`) => recordsPage(page(body), url).list?.rows ?? [];

const card = (name: string, phone: string, more = '') =>
  `<div class="card"><h3>${name}</h3><p>${phone}</p><p>${name.toLowerCase().replace(/\W/g, '')}@example.in</p>${more}</div>`;

describe('recordsPage: lists', () => {
  it('reads cards: name, phone, email, address, site, and a link to the entry', () => {
    const more =
      '<p>12 Ashram Road, Ahmedabad - 380009</p><a href="/member/1">View profile</a><a href="https://shah.example">Website</a>';
    const rows = rowsOf(
      card('Shah Traders', '98250 11111', more) +
        card('Patel & Co', '079-2658 2301') +
        card('Mehta LLP', '+91 9825022222'),
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      Name: 'Shah Traders',
      Phone: '98250 11111',
      Email: 'shahtraders@example.in',
      Address: '12 Ashram Road, Ahmedabad - 380009',
      Website: 'https://shah.example/',
      Link: `${SITE}/member/1`,
    });
    expect(rows[1].Phone).toBe('079-2658 2301');
  });

  it('reads a table by its header, in Hindi too, and keeps the other columns', () => {
    const rows = rowsOf(
      `<table><tr><th>क्र. सं.</th><th>नाम</th><th>मोबाइल</th><th>Licence No.</th></tr>
       <tr><td>1</td><td><a href="/a">Asha Shah</a></td><td>9825011111</td><td>1234567890</td></tr>
       <tr><td>2</td><td>Ravi Patel</td><td>9825022222</td><td>9825099999</td></tr></table>`,
    );
    expect(rows).toEqual([
      { Name: 'Asha Shah', Phone: '9825011111', 'Licence No.': '1234567890', Link: `${SITE}/a` },
      { Name: 'Ravi Patel', Phone: '9825022222', 'Licence No.': '9825099999' },
    ]);
  });

  it('joins a list split over several tables and drops a header repeated inside', () => {
    const head = '<tr><th>Name</th><th>Phone</th></tr>';
    const rows = rowsOf(
      `<table>${head}<tr><td>Asha Shah</td><td>9825011111</td></tr></table>
       <table>${head}<tr><td>Ravi Patel</td><td>9825022222</td></tr>${head}<tr><td>Mira Joshi</td><td>9825033333</td></tr></table>`,
    );
    expect(rows.map(r => r.Name)).toEqual(['Asha Shah', 'Ravi Patel', 'Mira Joshi']);
  });

  it('reads entries whose fields are a label with its value under it', () => {
    const field = (label: string, value: string) =>
      `<div class="view"><div class="title"><span>${label}</span></div><div class="value"><span>${value}</span></div></div>`;
    const entry = (name: string, n: number) =>
      `<div class="entry">${field('Name', name)}${field('Registration No.', `INA00000${n}`)}${field('Telephone', `982501111${n}`)}${field('Address', `${n} M G Road, Mumbai`)}</div>`;
    const rows = rowsOf(entry('Alpha Advisers', 1) + entry('Beta Capital', 2) + entry('Gamma Wealth', 3));
    expect(rows).toHaveLength(3);
    expect(rows[2]).toEqual({
      Name: 'Gamma Wealth',
      'Registration No.': 'INA000003',
      Phone: '9825011113',
      Address: '3 M G Road, Mumbai',
    });
  });

  it('reads headings with their text under them, without a box around each', () => {
    const entry = (name: string, n: number) => `<h2>${name}</h2><p>Phone: 982501111${n}</p><p>Open daily</p>`;
    expect(
      rowsOf(`<div>${entry('North Branch', 1)}${entry('South Branch', 2)}${entry('East Branch', 3)}</div>`),
    ).toEqual([
      expect.objectContaining({ Name: 'North Branch', Phone: '9825011111' }),
      expect.objectContaining({ Name: 'South Branch', Phone: '9825011112' }),
      expect.objectContaining({ Name: 'East Branch', Phone: '9825011113' }),
    ]);
  });

  it('takes a name cut short from its title, and numbers from tel: and WhatsApp links', () => {
    const entry = (name: string, n: number) =>
      `<li><a href="/p/${n}" title="${name}">${name.slice(0, 8)}...</a><a href="tel:+91982501111${n}">Call</a><a href="https://wa.me/91982502222${n}">Chat</a></li>`;
    const rows = rowsOf(`<ul>${entry('Sunrise Hospital', 1)}${entry('Sunset Clinic', 2)}</ul>`);
    expect(rows[0]).toMatchObject({ Name: 'Sunrise Hospital', Phone: '+919825011111, +919825022221' });
  });

  it('takes the bold words before an address and an email as the name', () => {
    const entry = (name: string, n: number) =>
      `<li><p><strong>${name}</strong> <a href="mailto:a${n}@b.in">a${n}@b.in</a> ${n} High Street, Cheyenne, WY 82001 <a href="https://s${n}.example/">site</a></p><p>We help.</p></li>`;
    expect(rowsOf(`<ul>${entry('Acme, Inc.', 1)}${entry('Beta Ltd', 2)}</ul>`)[0]).toMatchObject({
      Name: 'Acme, Inc.',
      Email: 'a1@b.in',
      Address: '1 High Street, Cheyenne, WY 82001 site',
    });
  });

  it('keeps a name with a colon whole, and does not link an entry to its category', () => {
    const entry = (name: string, href: string) =>
      `<div class="item"><h3><a href="${href}">${name}</a></h3><a href="/c/red">Red</a><a href="/c/big">Big</a></div>`;
    const rows = rowsOf(
      entry('Sapiens: A Brief History', '/b/1') +
        entry('Dune: Part Two', 'https://other.example/2') +
        entry('Emma', '/b/3'),
    );
    expect(rows.map(r => [r.Name, r.Link])).toEqual([
      ['Sapiens: A Brief History', `${SITE}/b/1`],
      ['Dune: Part Two', undefined],
      ['Emma', `${SITE}/b/3`],
    ]);
  });

  it('does not take years, dates, prices or licence numbers for phones', () => {
    const entry = (name: string, text: string) => `<div class="item"><h3>${name}</h3><p>${text}</p></div>`;
    const rows = rowsOf(
      entry('First', '1883-1993') +
        entry('Second', 'Updated 03/08/2026, ₹ 12,50,000') +
        entry('Third', 'GSTIN 24ABCDE1234F1Z5, Reg. No. 9825011111'),
    );
    expect(rows).toHaveLength(3);
    expect(rows.some(r => r.Phone)).toBe(false);
  });

  it('finds no list in the sections of a home page', () => {
    const body =
      '<main><section class="s"><h2>About us</h2><p>We sell.</p></section><section class="s"><h2>Plans</h2><ul><li>A</li><li>B</li></ul><img></section>' +
      '<section class="s"><blockquote>Great!</blockquote><cite>Asha</cite></section></main><footer><p>Call +91 98250 11111</p></footer>';
    const { list, site } = recordsPage(page(body), `${SITE}/`);
    expect(list?.contacts ?? 0).toBe(0);
    expect(site.Phone).toBe('+91 98250 11111');
  });

  it('reads on in the same list, even when the last page has one entry', () => {
    const first = recordsPage(page(card('One', '9825011111') + card('Two', '9825022222')), `${SITE}/list`);
    const last = page(card('Three', '9825033333') + '<div class="other"><p>a</p><p>b</p></div>');
    expect(recordsPage(last, `${SITE}/list?page=2`).list).toBeNull();
    expect(recordsPage(last, `${SITE}/list?page=2`, first.list!.shape).list?.rows).toEqual([
      expect.objectContaining({ Name: 'Three' }),
    ]);
  });

  it('follows numbered pages without a Next link', () => {
    const links = '<a href="/list?page=1">1</a><b>2</b><a href="/list?page=3">3</a><a href="/list?page=4">4</a>';
    expect(recordsPage(page(links), `${SITE}/list?page=2`).next).toBe(`${SITE}/list?page=3`);
    const years = '<a href="/archive/2024">2024</a><a href="/archive/2026">2026</a>';
    expect(recordsPage(page(years), `${SITE}/archive`).next).toBeNull();
  });
});

describe('recordsPage: one profile or site', () => {
  it('takes the entry from the main part and the site from everywhere', () => {
    const { subject, site, contactPages } = recordsPage(
      page(
        '<header><a href="/contact-us">Contact us</a></header><main><h1>Dr Asha Shah</h1><p>Mobile: 98250 11111</p><p>Speciality: Eyes</p></main><footer>Help desk 079 2658 2301</footer>',
      ),
      `${SITE}/doctor/1`,
    );
    expect(subject).toEqual({ Name: 'Dr Asha Shah', Phone: '98250 11111', Speciality: 'Eyes' });
    expect(site.Phone).toBe('98250 11111, 079 2658 2301');
    expect(contactPages).toEqual([`${SITE}/contact-us`]);
  });

  it('reads schema.org data', () => {
    const json = {
      '@type': 'LocalBusiness',
      name: 'Shah Traders',
      telephone: '+91 79 2658 2301',
      address: { streetAddress: '12 Ashram Road', addressLocality: 'Ahmedabad', postalCode: '380009' },
    };
    const { site } = recordsPage(
      page('<p>Welcome</p>', `<script type="application/ld+json">${JSON.stringify(json)}</script>`),
      `${SITE}/`,
    );
    expect(site).toMatchObject({
      Name: 'Shah Traders',
      Phone: '+91 79 2658 2301',
      Address: '12 Ashram Road, Ahmedabad, 380009',
    });
  });

  it('shows an email its owner spelt out as it is written', () => {
    const { subject } = recordsPage(
      page('<main><h1>Asha Shah</h1><p>asha[at]example[dot]in</p></main>'),
      `${SITE}/m/1`,
    );
    expect(subject).toEqual({ Name: 'Asha Shah', 'Email as written': 'asha[at]example[dot]in' });
  });

  it('says when emails are written by a script, and does not show the placeholder', () => {
    const got = recordsPage(
      page(
        '<p>Email <a href="/cdn-cgi/l/email-protection#ab"><span data-cfemail="ab">[email&#160;protected]</span></a></p>',
      ),
      `${SITE}/`,
    );
    expect(got.hidden).toBe(true);
    expect(JSON.stringify(got.subject)).not.toContain('protected');
  });

  it('reads the contacts of a PDF line by line', () => {
    const { list } = recordsText('Asha Shah 9825011111 asha@example.in\nIntro\nRavi 9825022222\nMira 9825033333', SITE);
    expect(list?.rows[0]).toEqual({ Phone: '9825011111', Email: 'asha@example.in', Details: 'Asha Shah' });
    expect(list?.rows).toHaveLength(3);
  });
});

describe('rows together', () => {
  it('leaves out what several entries’ pages share, and keeps what the list said', () => {
    const subjects: Row[] = [
      { Phone: '079 26582301, 9825011111', Area: 'Eyes' },
      { Phone: '+91 79 2658 2301, 9825022222', Area: 'Eyes' },
    ];
    const row: Row = { Name: 'Asha', Area: 'Heart' };
    addDetails(row, subjects[0], sharedValues(subjects));
    expect(row).toEqual({ Name: 'Asha', Area: 'Heart', Phone: '9825011111' });
  });

  it('puts shared columns first and rare ones into Details', () => {
    const rows: Row[] = Array.from({ length: 10 }, (_, i) => ({ City: 'Surat', Name: `N${i}` }));
    rows[0].Fax = '123';
    const grid = toGrid(rows);
    expect(grid.headers).toEqual(['Name', 'City', 'Details']);
    expect(grid.rows[0]).toEqual(['N0', 'Surat', 'Fax: 123']);
  });
});

describe('runAuto', () => {
  const run = async (
    site: Record<string, string>,
    dto: Partial<Parameters<typeof runAuto>[1]> = {},
    robots = '',
    keep = true,
  ) => {
    const opened: string[] = [];
    const saved: string[][][] = [];
    const fetcher = {
      fetch: (url: string): Promise<Fetched> => {
        opened.push(url.replace(SITE, ''));
        const html = site[url.replace(SITE, '')];
        return Promise.resolve({
          url,
          status: html ? 200 : 404,
          html: html ?? '',
          engine: 'http',
          // A page that starts with this mark is one the fetcher could not render.
          problem: html === 'REFUSED' ? 'blocked' : html?.startsWith('<!--js-->') ? 'javascript' : html ? null : 'gone',
          tried: [],
        } as unknown as Fetched);
      },
      eachPagedHtml: () => Promise.reject(new Error('no browser here')),
    } as unknown as ScraperFetchService;
    const job = { id: 'j', businessId: 'b', done: 0, failed: 0, found: 0 } as unknown as ScrapeJob;
    const deps: AutoDeps = {
      fetcher,
      pages: keep
        ? ({
            create: (p: unknown) => p,
            save: (p: { data: { table: string[][] } }) => (saved.push(p.data.table), Promise.resolve(p)),
          } as unknown as Repository<ScrapePage>)
        : undefined,
      robots: () => Promise.resolve(parseRobots(robots)),
      savedNow: () => new Date(),
      reason: err => (err as Error).message,
      problemText: p => p,
    };
    await runAuto(job, { url: `${SITE}/list`, ...dto }, new AbortController().signal, deps);
    const result = job.result as { headers: string[]; rows: string[][]; total: number; note: string };
    const rows = saved.flat().map(r => Object.fromEntries(result.headers.map((h, i) => [h, r[i]])));
    return { ...result, rows, opened, preview: result.rows };
  };
  const list = (from: number, next = '') =>
    page([0, 1].map(i => card(`Member ${from + i}`, `98250111${10 + from + i}`)).join('') + next);

  it('makes no row out of a page that did not render, such as a loading or bot-check screen', async () => {
    const screen =
      '<!--js--><html><head><title>One moment, please...</title></head><body><script src="/x.js"></script></body></html>';
    const got = await run({ '/': screen }, { url: `${SITE}/` });
    expect(got.rows).toEqual([]);
    expect(got.preview).toEqual([]);
    expect(got.note).toContain('could not be read (javascript)');
    expect(got.note).not.toContain('No phone number or email');
  });

  it('reads all pages of a list and keeps an entry that comes twice once', async () => {
    const got = await run({
      '/list': list(1, '<a href="/list?p=2">Next</a>'),
      '/list?p=2': list(2, '<a href="/list?p=3">Next</a>'),
      '/list?p=3': list(4),
    });
    expect(got.rows.map(r => r.Name)).toEqual(['Member 1', 'Member 2', 'Member 3', 'Member 4', 'Member 5']);
    expect(got.note).toBe('');
  });

  it('gives the rows in the job’s result when the caller has no place to save them', async () => {
    const got = await run({ '/list': list(1) }, {}, '', false);
    expect(got.rows).toEqual([]);
    expect(got.preview.map(r => r[got.headers.indexOf('Name')])).toEqual(['Member 1', 'Member 2']);
  });

  it('says when it stopped at the page limit, and when a page could not be read', async () => {
    const site = {
      '/list': list(1, '<a href="/list?p=2">Next</a>'),
      '/list?p=2': list(3, '<a href="/list?p=3">Next</a>'),
    };
    expect((await run(site, { maxPages: 2 })).note).toMatch(/Stopped after 2 pages/);
    expect((await run(site)).note).toMatch(/p=3 could not be read/);
  });

  it('opens the entries’ own pages for their phones, without the site’s own number', async () => {
    const names = ['Asha', 'Ravi', 'Mira', 'Kiran'];
    const site: Record<string, string> = {
      '/list': page(
        names.map((n, i) => `<li class="m"><h3><a href="/m/${i}">Dr ${n}</a></h3><p>Eyes</p></li>`).join(''),
      ),
    };
    names.forEach((n, i) => {
      site[`/m/${i}`] = page(`<h1>Dr ${n}</h1><p>Mobile 982501111${i}</p><p>Hospital desk 079 2658 2301</p>`);
    });
    const got = await run(site);
    expect(got.rows.map(r => [r.Name, r.Phone])).toEqual(names.map((n, i) => [`Dr ${n}`, `982501111${i}`]));
  });

  it('opens only three of them when they say no phone or email', async () => {
    const items = Array.from(
      { length: 9 },
      (_, i) => `<li class="m"><h3><a href="/m/${i}">Thing ${i}</a></h3><p>Red</p></li>`,
    );
    const site = Object.fromEntries(items.map((_, i) => [`/m/${i}`, page(`<h1>Thing ${i}</h1>`)]));
    const got = await run({ ...site, '/list': page(items.join('')) });
    expect(got.total).toBe(9);
    expect(got.opened).toHaveLength(4);
    expect(got.note).toMatch(/No phone number or email/);
  });

  it('from a home page gives the company, then the people its own pages list', async () => {
    const got = await run(
      {
        '/': page('<h1>Shah Traders</h1><a href="/contact">Contact</a><a href="/team">Our team</a>'),
        '/contact': page('<p>Call 079 2658 2301</p><p>info@example.in</p>'),
        '/team': page(
          card('Asha Shah', '9825011111') + card('Ravi Patel', '9825022222') + card('Mira Joshi', '9825033333'),
        ),
      },
      { url: `${SITE}/` },
    );
    expect(got.rows[0]).toMatchObject({ Phone: '079 2658 2301', Email: 'info@example.in', Website: SITE });
    expect(got.rows.slice(1).map(r => r.Name)).toEqual(['Asha Shah', 'Ravi Patel', 'Mira Joshi']);
  });

  it('stops at a refusal and says so, keeping what it has', async () => {
    const got = await run({ '/list': list(1, '<a href="/list?p=2">Next</a>'), '/list?p=2': 'REFUSED' });
    expect(got.total).toBe(2);
    expect(got.note).toMatch(/p=2 could not be read \(blocked\)/);
    expect((await run({ '/list': 'REFUSED' })).total).toBe(0);
  });

  it('says so when the page counts more entries than were read', async () => {
    const first = list(1, '<p>Showing 1 to 2 of 1,118 entries</p><a href="/list?p=2">Next</a>');
    expect((await run({ '/list': first, '/list?p=2': list(3) })).note).toMatch(
      /Not complete: .* 1118 entries, 4 were read/,
    );
    const all = list(1, '<p>Showing 1 to 2 of 4 entries</p><a href="/list?p=2">Next</a>');
    expect((await run({ '/list': all, '/list?p=2': list(3) })).note).toBe('');
    // "1 - 5 of 90" about something else than this list
    const other = list(1, '<p>Reviews 1 - 5 of 90</p><a href="/list?p=2">Next</a>');
    expect((await run({ '/list': other, '/list?p=2': list(3) })).note).toBe('');
  });

  it('gives one entry for a profile page', async () => {
    const got = await run(
      { '/doctor/1': page('<main><h1>Dr Asha Shah</h1><p>Mobile: 98250 11111</p></main>') },
      { url: `${SITE}/doctor/1` },
    );
    expect(got.rows).toEqual([{ Name: 'Dr Asha Shah', Phone: '98250 11111', Link: `${SITE}/doctor/1` }]);
  });

  it('keeps to robots.txt, for the start page and for the entries’ pages', async () => {
    await expect(run({ '/list': list(1) }, {}, 'User-agent: *\nDisallow: /')).rejects.toThrow(/robots.txt/);
    const items = [0, 1, 2].map(i => `<li class="m"><h3><a href="/m/${i}">Dr ${i} Shah</a></h3><p>Eyes</p></li>`);
    const got = await run({ '/list': page(items.join('')) }, {}, 'User-agent: *\nDisallow: /m/');
    expect(got.opened).toEqual(['/list']);
  });

  it('knows the sites that have a tab of their own', () => {
    expect(ownTab('https://www.instagram.com/someone/')).toBe('Instagram');
    expect(ownTab('https://notinstagram.com/')).toBeUndefined();
  });
});
