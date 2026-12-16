import type { ChildProcess } from 'child_process';
import * as path from 'path';
import * as cheerio from 'cheerio';
import { relocate } from './scraper-adaptive';
import { parsePage, visibleTextLength } from './scraper-html';
import { PageParser } from './scraper-parse';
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
