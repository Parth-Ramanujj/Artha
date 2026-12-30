import { BadRequestException } from '@nestjs/common';
import AdmZip from 'adm-zip';
import { limiter } from '../../../common/utils/limiter';
import { assertSafeWorkbook, readTableFile, type Cell } from '../../../common/utils/workbook';
import type { MappingColumn } from '../entities/seller-listing.entity';
import { guessField } from './listing-fields';

// The marketplace's own workbook is changed as text: only the new rows are written, and the drop-down lists, the macros
// and the hidden sheets stay as they are. exceljs drops part of those, and makes an object for each cell of a range, so
// one rule for whole columns would fill the memory of the server.

/** How far down a sheet the headings are looked for. */
const HEADING_ROWS = 20;
/** The most columns Excel knows. */
const MAX_SHEET_COLUMNS = 16_384;
/** Longer headings are cut: some marketplaces put the whole explanation in them. */
export const MAX_HEADING = 300;
const oneWorkbook = limiter(1, 10);
const unreadable = () => new BadRequestException('This is not a readable .xlsx file');

/** The same heading, whatever the spaces and capitals. */
export const headingKey = (text: string): string =>
  text.trim().slice(0, MAX_HEADING).trim().replace(/\s+/g, ' ').toLowerCase();

interface Element {
  start: number;
  end: number;
  attrs: string;
  inner: string;
}

/** The elements with this name, one after the other. Looks for text, not with one pattern: that can take minutes. */
function* elements(xml: string, name: string): Generator<Element> {
  const open = `<${name}`;
  const shut = `</${name}>`;
  let start = xml.indexOf(open);
  while (start >= 0) {
    if (!/[\s/>]/.test(xml[start + open.length] ?? '')) {
      start = xml.indexOf(open, start + open.length);
      continue;
    }
    const tagEnd = xml.indexOf('>', start);
    const alone = xml[tagEnd - 1] === '/';
    const close = alone ? tagEnd : xml.indexOf(shut, tagEnd);
    if (tagEnd < 0 || close < 0) throw unreadable();
    const end = alone ? tagEnd + 1 : close + shut.length;
    yield {
      start,
      end,
      attrs: xml.slice(start + open.length, alone ? tagEnd - 1 : tagEnd),
      inner: alone ? '' : xml.slice(tagEnd + 1, close),
    };
    start = xml.indexOf(open, end);
  }
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (xml: string) =>
  xml
    .replace(/_x000D_/g, '')
    .replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{2,4}));/gi, (all, dec?: string, hex?: string, name?: string) => {
      if (name) return NAMED[name] ?? all;
      const code = dec ? Number(dec) : parseInt(hex!, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    });
const escaped = (text: string) =>
  text
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '') // not allowed in XML
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const ATTRIBUTES = new Map(
  ['r', 's', 't', 'id', 'Id', 'name', 'state', 'Target'].map(name => [
    name,
    new RegExp(`\\s(?:\\w+:)?${name}=(?:"([^"]*)"|'([^']*)')`),
  ]),
);
function attr(attrs: string, name: string): string | null {
  const found = ATTRIBUTES.get(name)!.exec(attrs);
  return found ? plain(found[1] ?? found[2]) : null;
}
/** Files of some programs write every name with a prefix: <x:row>. */
const prefixOf = (xml: string, root: string) => new RegExp(`<(\\w{1,20}:)?${root}[\\s>]`).exec(xml)?.[1] ?? '';

function columnNumber(ref: string): number {
  const letters = /^[A-Z]{1,3}/.exec(ref)?.[0];
  if (!letters) throw unreadable();
  return [...letters].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0);
}
const columnName = (n: number): string =>
  n > 0 ? columnName(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)) : '';

interface Row extends Element {
  number: number;
}
interface OldCell {
  xml: string;
  style: string | null;
  formula: boolean;
  text: string;
}

class Sheet {
  private readonly p: string;
  constructor(
    readonly name: string,
    readonly path: string,
    readonly xml: string,
    private readonly texts: string[],
  ) {
    this.p = prefixOf(xml, 'worksheet');
  }

  *rows(): Generator<Row> {
    let number = 0;
    for (const row of elements(this.xml, `${this.p}row`)) {
      number = Number(attr(row.attrs, 'r') ?? number + 1);
      yield { ...row, number };
    }
  }

  cells(row: Row): Map<number, OldCell> {
    const cells = new Map<number, OldCell>();
    let column = 0;
    for (const { start, end, attrs, inner } of elements(row.inner, `${this.p}c`)) {
      const ref = attr(attrs, 'r');
      column = ref ? columnNumber(ref) : column + 1;
      if (column > MAX_SHEET_COLUMNS) throw unreadable();
      const type = attr(attrs, 't');
      const value = () => plain([...elements(inner, `${this.p}v`)][0]?.inner ?? '');
      cells.set(column, {
        xml: row.inner.slice(start, end),
        style: attr(attrs, 's'),
        formula: inner.includes(`<${this.p}f`),
        text:
          type === 's' ? (this.texts[Number(value())] ?? '') : type === 'inlineStr' ? textOf(inner, this.p) : value(),
      });
    }
    return cells;
  }

  /** The rows that can hold the headings: number → what each column says. */
  *top(): Generator<{ number: number; headings: Map<number, string> }> {
    let read = 0;
    for (const row of this.rows()) {
      if (row.number > HEADING_ROWS || ++read > HEADING_ROWS) return;
      const headings = [...this.cells(row)].map(([column, cell]) => [column, cell.text.trim()] as const);
      yield { number: row.number, headings: new Map(headings.filter(([, text]) => text)) };
    }
  }

  /** The sheet with these rows under the heading row, and under what is already in those columns. */
  withRows(headerRow: number, columns: (number | null)[], rows: Cell[][]): string {
    const used = columns.filter(c => c !== null);
    let first = headerRow + 1;
    for (const row of this.rows()) {
      if (row.number <= headerRow) continue;
      const cells = this.cells(row);
      if (used.some(c => cells.get(c)?.text.trim())) first = row.number + 1;
    }
    const old = new Map<number, { row: Row; cells: Map<number, OldCell> }>();
    let from = 0; // the text before the new rows ends here
    for (const row of this.rows()) {
      if (row.number < first) from = row.end;
      else if (row.number < first + rows.length) old.set(row.number, { row, cells: this.cells(row) });
    }
    let to = from; // and what comes after them starts here
    const lines = rows.map((values, i) => {
      const number = first + i;
      const now = old.get(number);
      if (now) to = Math.max(to, now.row.end);
      const cells = new Map([...(now?.cells ?? [])].map(([column, cell]) => [column, cell.xml]));
      values.forEach((value, at) => {
        const column = columns[at];
        const cell = column === null ? undefined : now?.cells.get(column);
        if (column === null || value === null || value === '' || cell?.formula) return; // the file works it out itself
        cells.set(column, this.cell(`${columnName(column)}${number}`, cell?.style ?? null, value));
      });
      const attrs = (now?.row.attrs ?? '').replace(/\s(?:r|spans)=(?:"[^"]*"|'[^']*')/g, '');
      const inner = [...cells].sort(([a], [b]) => a - b).map(([, xml]) => xml);
      return `<${this.p}row r="${number}"${attrs}>${inner.join('')}</${this.p}row>`;
    });
    const xml = this.xml.slice(0, from) + lines.join('') + this.xml.slice(to);
    // The size a sheet says it has would be wrong now; it may be left out.
    const [size] = elements(xml, `${this.p}dimension`);
    return size ? xml.slice(0, size.start) + xml.slice(size.end) : xml;
  }

  private cell(ref: string, style: string | null, value: string | number): string {
    const start = `<${this.p}c r="${ref}"${style ? ` s="${style}"` : ''}`;
    if (typeof value === 'number') return `${start}><${this.p}v>${value}</${this.p}v></${this.p}c>`;
    const text = `<${this.p}t xml:space="preserve">${escaped(value)}</${this.p}t>`;
    return `${start} t="inlineStr"><${this.p}is>${text}</${this.p}is></${this.p}c>`;
  }
}

const textOf = (xml: string, prefix: string) => Array.from(elements(xml, `${prefix}t`), t => plain(t.inner)).join('');

/** The sheets a person sees, in their order. */
async function openWorkbook<T>(buffer: Buffer, use: (sheets: Sheet[], zip: AdmZip) => T): Promise<T> {
  return oneWorkbook(async () => {
    await assertSafeWorkbook(buffer);
    let zip: AdmZip;
    let sheets: Sheet[];
    try {
      zip = new AdmZip(buffer, { noSort: true });
      const part = (path: string) => zip.getEntry(path)?.getData().toString('utf-8');
      const book = part('xl/workbook.xml')!;
      const paths = new Map(
        Array.from(elements(part('xl/_rels/workbook.xml.rels')!, 'Relationship'), r => [
          attr(r.attrs, 'Id'),
          (attr(r.attrs, 'Target') ?? '').replace(/^\/?(?:xl\/)?/, 'xl/'),
        ]),
      );
      const shared = part('xl/sharedStrings.xml') ?? '';
      const p = prefixOf(shared, 'sst');
      const texts = Array.from(elements(shared, `${p}si`), si => textOf(si.inner, p));
      const read = new Set<string>(); // each part once, however often the list names it
      sheets = [...elements(book, `${prefixOf(book, 'workbook')}sheet`)].flatMap(({ attrs }) => {
        const path = paths.get(attr(attrs, 'id'));
        if (!path || read.has(path) || attr(attrs, 'state')?.toLowerCase().includes('hidden')) return [];
        read.add(path);
        const xml = part(path);
        return xml ? [new Sheet(attr(attrs, 'name') ?? '', path, xml, texts)] : [];
      });
      sheets.forEach(sheet => [...sheet.top()]); // unreadable is said here, not later
    } catch {
      throw unreadable();
    }
    return use(sheets, zip);
  });
}

export interface OwnHeadings {
  sheetName: string | null;
  headerRow: number;
  headings: string[];
}

/** Where the headings of the marketplace's own file are: the row with the most headings we know. */
export async function readHeadings(fileName: string, buffer: Buffer): Promise<OwnHeadings> {
  const rows: { known: number; found: OwnHeadings }[] = [];
  const add = (sheetName: string | null, headerRow: number, texts: string[]) => {
    const headings = texts.map(t => t.trim().slice(0, MAX_HEADING).trim()).filter(Boolean);
    rows.push({ known: headings.filter(guessField).length, found: { sheetName, headerRow, headings } });
  };
  if (/\.(csv|txt)$/i.test(fileName)) {
    (await readTableFile(fileName, buffer, HEADING_ROWS)).rows.forEach((texts, i) => add(null, i + 1, texts));
  } else {
    assertExcel(fileName);
    await openWorkbook(buffer, sheets => {
      for (const sheet of sheets)
        for (const { number, headings } of sheet.top())
          add(
            sheet.name,
            number,
            [...headings].sort(([a], [b]) => a - b).map(([, text]) => text),
          );
    });
  }
  const most = Math.max(0, ...rows.map(r => r.known));
  if (!most)
    throw new BadRequestException(
      'No heading such as SKU, Title or MRP was found in the first 20 rows. Upload the empty file of the marketplace.',
    );
  return rows.find(r => r.known === most)!.found;
}

/** The marketplace's own file with these rows under its headings; everything else in it stays the same. */
export async function fillOwnFile(
  fileName: string,
  buffer: Buffer,
  mapping: { columns: Pick<MappingColumn, 'name' | 'required'>[]; sheetName: string | null; headerRow: number | null },
  rows: Cell[][],
): Promise<Buffer> {
  assertExcel(fileName);
  const wanted = mapping.columns.map(c => headingKey(c.name));
  return openWorkbook(buffer, (sheets, zip) => {
    let best: { sheet: Sheet; row: number; columns: (number | null)[]; score: number } | null = null;
    for (const sheet of sheets) {
      for (const { number, headings } of sheet.top()) {
        const places = new Map<string, number[]>();
        for (const [column, text] of [...headings].sort(([a], [b]) => a - b))
          places.set(headingKey(text), [...(places.get(headingKey(text)) ?? []), column]);
        // The same heading twice in the file: the first column of the mapping goes in the first one.
        const columns = wanted.map(key => places.get(key)?.shift() ?? null);
        const matches = columns.filter(c => c !== null).length;
        // An example sheet often has the same headings: then the one the mapping was read from.
        const same = sheet.name === mapping.sheetName ? (number === mapping.headerRow ? 0.5 : 0.25) : 0;
        if (matches && (!best || matches + same > best.score))
          best = { sheet, row: number, columns, score: matches + same };
      }
    }
    const found = best;
    const missing = mapping.columns.filter((c, i) => !found || (c.required && found.columns[i] === null));
    if (!found || missing.length)
      throw new BadRequestException(
        `These headings are not in the file: ${missing
          .slice(0, 5)
          .map(c => `"${c.name.slice(0, 60)}"`)
          .join(', ')}. Read this file in the mapping first.`,
      );
    zip.updateFile(found.sheet.path, Buffer.from(found.sheet.withRows(found.row, found.columns, rows), 'utf-8'));
    return zip.toBuffer(); // toBufferPromise of adm-zip 0.6 fails for parts that did not change
  });
}

function assertExcel(fileName: string): void {
  if (!/\.xls[xm]$/i.test(fileName))
    throw new BadRequestException('Upload the .xlsx file of the marketplace. Save an old .xls file as .xlsx first.');
}
