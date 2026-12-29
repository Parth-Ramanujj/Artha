import type { ChildProcess } from 'child_process';
import * as path from 'path';
import * as cheerio from 'cheerio';
import { relocate } from './scraper-adaptive';
import { parsePage, tablePage, visibleTextLength } from './scraper-html';
import { PageParser } from './scraper-parse';
import { recordsPage } from './scraper-records';
import { parseRobots, parseSitemap } from './scraper-urls';

const nest = (tag: string, depth: number, inner: string) =>
  `<${tag}>`.repeat(depth) + inner + `</${tag}>`.repeat(depth);
const quickly = <T>(fn: () => T): T => {
  const started = Date.now();
  const result = fn();
  expect(Date.now() - started).toBeLessThan(10_000); // each took minutes or more before; a busy machine needs the room
  return result;
};

describe('pages built to be slow', () => {
  it('reads deeply nested quotes', () => {
    const page = quickly(() => parsePage(nest('blockquote', 40, 'deep'), 'https://s.test/'));
    expect(page.markdown).toContain('deep');
  });

  it('reads tables inside tables once each', () => {
    const cell = (inner: string) => `<table><tr><td>before ${inner}</td></tr></table>`;
    let html = '<table><tr><th>Plan</th></tr><tr><td>Starter</td></tr></table>';
    for (let i = 0; i < 18; i++) html = cell(html);
    const { markdown } = quickly(() => parsePage(html, 'https://s.test/'));
    expect(markdown.match(/Starter/g)).toHaveLength(1);
    expect(markdown).toContain('| Plan |\n| --- |\n| Starter |');
  });

  it('looks for a moved element in a long list', () => {
    const list = (cls: string) => cheerio.load(`<ul>${`<li class="${cls}">x</li>`.repeat(3000)}</ul>`);
    const names = Array<string>(3000).fill('li');
    const stored = { tag: 'li', text: 'x', attrs: { class: 'old' }, path: ['html', 'body', 'ul'], parent: null };
    expect(quickly(() => relocate(list('new'), { ...stored, siblings: names, children: [] }))).not.toBeNull();
  });

  it('measures text between tags that never close', () => {
    quickly(() => visibleTextLength('<'.repeat(1_000_000)));
    quickly(() => visibleTextLength('<script '.repeat(200_000)));
    expect(visibleTextLength('<p>one</p><script>var a = "<b>";</script> <style>x</style>two <svg>rest')).toBe(12);
  });

  it('reads a sitemap entry and a robots rule full of spaces', () => {
    quickly(() => parseSitemap(`<loc>${' '.repeat(100_000)}<x>`.repeat(5)));
    quickly(() => parseRobots(`Disallow: a${' '.repeat(1_000_000)}x`));
    expect(parseSitemap('<loc>\n https://s.test/a \n</loc>').urls).toEqual(['https://s.test/a']);
  });

  it('leaves out a side list of 30,000 words, deep in the page', () => {
    const text = 'Text of the page. '.repeat(20).trim();
    const side = `<aside>${'<b>x</b>'.repeat(30_000)}</aside>`;
    const { markdown } = quickly(() => parsePage(`${nest('div', 80, side)}<p>${text}</p>`, 'https://s.test/'));
    expect(markdown).toBe(text);
  });

  it('reads a code block of 40,000 marked-up words, with its language named at the end', () => {
    const pre = `<pre>${'<b>x</b> '.repeat(40_000)}<code class="language-ts">end</code></pre>`;
    const { markdown } = quickly(() => parsePage(nest('div', 60, pre), 'https://s.test/'));
    expect(markdown.slice(0, 12)).toBe('```ts\nx x x ');
    expect(markdown.slice(-10)).toBe(' x end\n```');
  });

  it('takes a selector that matches every cell of a table of 50,000', () => {
    const row = `<tr>${'<td><b>v</b></td>'.repeat(50)}</tr>`;
    const html = nest('div', 40, `<table>${row.repeat(1000)}</table>`);
    const { tables } = quickly(() => tablePage(html, 'https://s.test/', 'td'));
    expect(tables).toEqual([Array<string[]>(1000).fill(Array<string>(50).fill('v'))]);
  });

  it('reads a list of 25,000 entries under one element', () => {
    const name = (i: number) => i.toString(26).replace(/\d/g, d => 'qrstuvwxyz'[Number(d)]);
    const items = Array.from({ length: 25_000 }, (_, i) => `<li><b>Shop ${name(i)}</b> ${name(i)}@s.test</li>`);
    const { list } = quickly(() => recordsPage(`<ul>${items.join('\n')}</ul>`, 'https://s.test/list'));
    expect(list?.rows).toHaveLength(25_000);
    expect(list?.rows[24_999]).toEqual({ Name: `Shop ${name(24_999)}`, Email: `${name(24_999)}@s.test`, Details: '' });
  });
});

describe('parse process', () => {
  const TS_NODE_COMPILER_OPTIONS = JSON.stringify({
    module: 'commonjs',
    moduleResolution: 'node',
    resolvePackageJsonExports: false,
    ignoreDeprecations: '6.0',
  });
  const make = (timeoutMs: number) =>
    new PageParser(
      path.join(__dirname, 'scraper-parse.worker.ts'),
      ['-r', 'ts-node/register/transpile-only'],
      { ...process.env, TS_NODE_COMPILER_OPTIONS },
      timeoutMs,
    );
  // Many open brackets make one link pattern quadratic: far longer than any limit below.
  const slow = '['.repeat(3_000_000);

  it('gives the same page as the direct call, and passes errors on', async () => {
    const parser = make(60_000);
    const html = '<h1>Hi</h1><p>Text with a <a href="/a">link</a></p>';
    await expect(parser.run('parsePage', html, 'https://s.test/', {})).resolves.toEqual(
      parsePage(html, 'https://s.test/', {}),
    );
    await expect(parser.run('docxToMarkdown', new Uint8Array([1, 2, 3]))).rejects.toThrow();
    await expect(parser.run('parseSitemap', '<loc>https://s.test/a</loc>')).resolves.toMatchObject({
      urls: ['https://s.test/a'],
    });
    await parser.close();
  }, 90_000);

  it('ends a page that takes too long, keeps the process responsive and reads the next one', async () => {
    const parser = make(20_000);
    let beats = 0;
    const beat = setInterval(() => beats++, 100);
    await expect(parser.run('parseMarkdownPage', slow, 'https://s.test/')).rejects.toThrow('too long');
    clearInterval(beat);
    expect(beats).toBeGreaterThan(50);
    Object.assign(parser, { timeoutMs: 60_000 }); // the new worker compiles TypeScript first, slow on a busy machine
    await expect(parser.run('parseMarkdownPage', '# Next', 'https://s.test/')).resolves.toMatchObject({
      title: 'Next',
    });
    await parser.close();
  }, 90_000);

  it('survives a page that eats all memory, and a process that dies between two pages', async () => {
    const parser = make(60_000);
    await expect(parser.run('parsePage', '<p>'.repeat(700_000), 'https://s.test/')).rejects.toThrow(
      'could not be read',
    );
    await expect(parser.run('parseMarkdownPage', '# Next', 'https://s.test/')).resolves.toMatchObject({
      title: 'Next',
    });
    const { child } = parser as unknown as { child: ChildProcess };
    await new Promise(resolve => child.once('exit', resolve).kill('SIGKILL'));
    await expect(parser.run('parseMarkdownPage', '# Again', 'https://s.test/')).resolves.toMatchObject({
      title: 'Again',
    });
    await parser.close();
  }, 200_000);
});

describe('one page of a table', () => {
  const at = 'https://s.test/list';
  const tables = (html: string, selector?: string) => tablePage(html, at, selector).tables;

  it('reads rows of one width with the header first, the biggest table first, and no layout tables', () => {
    const data =
      '<table><tr><th>Name ▲▼</th><th>City</th></tr><tr><td>Asha</td><td>Surat</td></tr><tr><td>Ravi</td></tr></table>';
    expect(tables(`<table><tr><td><table><tr><td>x</td></tr></table></td><td>${data}</td></tr></table>`)).toEqual([
      [
        ['Name', 'City'],
        ['Asha', 'Surat'],
        ['Ravi', ''],
      ],
      [['x']],
    ]);
  });

  it('keeps columns in line when a cell spans rows or columns', () => {
    const html =
      '<table><tr><th>State</th><th>City</th><th>No</th></tr><tr><td rowspan="2">Gujarat</td><td>Surat</td><td>1</td></tr>' +
      '<tr><td>Rajkot</td><td>2</td></tr><tr><td colspan="2">Total</td><td>3</td></tr></table>';
    expect(tables(html)[0].slice(1)).toEqual([
      ['Gujarat', 'Surat', '1'],
      ['Gujarat', 'Rajkot', '2'],
      ['Total', '', '3'],
    ]);
  });

  it('leaves out a line that says there are no rows, and takes a selector, even a broken one', () => {
    const html =
      '<table id="a"><tr><th>N</th><th>C</th></tr><tr><td colspan="2">No matching records found.</td></tr></table><table id="b"><tr><td>b</td></tr></table>';
    expect(tables(html)[0]).toEqual([['N', 'C']]);
    expect(tables(html, '#b')).toEqual([[['b']]]);
    expect(tables(html, '#b td')).toEqual([[['b']]]);
    expect(tables(`<div id="w">${html}</div>`, '#w')).toEqual(tables(html));
    expect(tables(html, '#b[')).toEqual([]);
  });

  it.each([
    ['<a rel="next" href="/p/2">2</a>', 'https://s.test/p/2', false],
    ['<a href="/p/9">»</a><a href="/p/3">›</a>', 'https://s.test/p/3', false],
    ['<a href="?page=2" aria-label="Next"><span>»</span></a>', 'https://s.test/list?page=2', false],
    ['<a href="/guide">Next steps in our guide</a><a href="/news">Show more</a>', null, false],
    ['<button>Next</button>', null, true],
    ['<a href="#">Next</a>', null, true],
    ['<button>Load more results</button>', null, true],
    ['<div class="carousel"><a href="#c">Next</a></div>', null, false],
  ])('finds the way to the next page in %s', (html, next, button) => {
    expect(tablePage(html, at)).toMatchObject({ next, button });
  });
});
