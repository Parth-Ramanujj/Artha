import { BadRequestException } from '@nestjs/common';
import AdmZip from 'adm-zip';
import ExcelJS from 'exceljs';
import { PassThrough, Readable } from 'stream';
import { buffer as readAll } from 'stream/consumers';
import { setImmediate as nextTurn } from 'timers/promises';
import { promisify } from 'util';
import { inflateRaw } from 'zlib';
import { allCsvRows, readStrictCell, strictCell } from './csv';
import { limiter } from './limiter';

const inflate = promisify(inflateRaw);
const MB = 1024 * 1024;
/** One workbook at a time, so several big ones together cannot fill the memory. */
const oneWorkbook = limiter(1, 10);

export interface UnpackLimits {
  /** Largest single part of the workbook, unpacked. */
  partBytes: number;
  /** All parts together, unpacked. */
  totalBytes: number;
  message: string;
}

const SHEET_LIMITS: UnpackLimits = {
  partBytes: 64 * MB,
  totalBytes: 160 * MB,
  message: 'This workbook is too large when unpacked (64 MB for one sheet, 160 MB in all). Split it, or upload a .csv',
};

/**
 * Refuses a workbook that unpacks to far more than its size suggests: it would use up the memory of the whole
 * server. The parts are really unpacked, up to the limit, because the sizes a zip declares can be false.
 */
export async function assertSafeWorkbook(zip: Buffer, limits: UnpackLimits = SHEET_LIMITS): Promise<void> {
  const unreadable = new BadRequestException('This is not a readable .xlsx file');
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0 || end + 22 > zip.length) throw unreadable;
  let pos = zip.readUInt32LE(end + 16);
  // The list of parts must end where the end record starts, so the parser reads the same parts as we do.
  if (pos + zip.readUInt32LE(end + 12) !== end) throw unreadable;
  let left = limits.totalBytes;
  while (pos < end) {
    if (pos + 46 > end || zip.readUInt32LE(pos) !== 0x02014b50) throw unreadable;
    const method = zip.readUInt16LE(pos + 10);
    const packed = zip.readUInt32LE(pos + 20);
    const local = zip.readUInt32LE(pos + 42);
    if ((method !== 0 && method !== 8) || local + 30 > zip.length) throw unreadable;
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (start + packed > zip.length) throw unreadable;
    const most = Math.min(left, limits.partBytes);
    let size = packed;
    if (method === 8) {
      try {
        size = (await inflate(zip.subarray(start, start + packed), { maxOutputLength: Math.max(1, most) })).length;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ERR_BUFFER_TOO_LARGE') throw unreadable;
        size = Infinity;
      }
    }
    if (size > most) throw new BadRequestException(limits.message);
    left -= size;
    pos += 46 + zip.readUInt16LE(pos + 28) + zip.readUInt16LE(pos + 30) + zip.readUInt16LE(pos + 32);
  }
}

/** What a cell shows. Of a formula only the saved result is used; it is never calculated. */
export function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text;
    if ('result' in value) return cellText(value.result);
    if ('richText' in value && Array.isArray(value.richText)) return value.richText.map(r => r.text).join('');
    if (value instanceof Date) return value.toISOString();
    return '';
  }
  return typeof value === 'string' ? value : String(value);
}

/**
 * The workbook with only its first sheet, and the parts in the order the row reader needs: it fails when the
 * list of sheets comes after a sheet, and writes temporary files when the texts do.
 */
function firstSheet(buffer: Buffer): Buffer {
  const zip = new AdmZip(buffer);
  const part = (name: string) => zip.getEntry(name)?.getData();
  const book = part('xl/workbook.xml')!;
  const rels = part('xl/_rels/workbook.xml.rels')!.toString('utf-8');
  const id = /<(?:\w+:)?sheet\s[^>]*?r:id="([^"]+)"/.exec(book.toString('utf-8'))![1];
  const target = [...rels.matchAll(/<Relationship\s[^>]*>/g)].map(m => m[0]).find(r => r.includes(`Id="${id}"`))!;
  const path = /Target="([^"]+)"/.exec(target)![1];
  const sheet = part(path.startsWith('/') ? path.slice(1) : `xl/${path}`)!;
  const out = new AdmZip(undefined, { noSort: true });
  const add = (name: string, data: Buffer) => out.addFile(name, data);
  add('xl/_rels/workbook.xml.rels', Buffer.from('<Relationships/>'));
  add('xl/workbook.xml', book);
  const styles = part('xl/styles.xml');
  if (styles) add('xl/styles.xml', styles);
  add('xl/sharedStrings.xml', part('xl/sharedStrings.xml') ?? Buffer.from('<sst/>'));
  add('xl/worksheets/sheet1.xml', sheet);
  return out.toBuffer();
}

export interface TableFile {
  /** The first row is usually the headings. Empty rows are left out. */
  rows: string[][];
  /** For each of `rows`, its number in the file, from 1. */
  numbers: number[];
  /** Rows past `maxRows`, which were left out. */
  notRead: number;
}

/** Excel saves a .csv in UTF-8, in UTF-16, or in the old Windows letters, where a dash is no letter of UTF-8. */
export function csvText(data: Buffer): string {
  const read = (encoding: string, fatal = false) => new TextDecoder(encoding, { fatal }).decode(data);
  let text: string;
  if (data[0] === 0xff && data[1] === 0xfe) text = read('utf-16le');
  else
    try {
      text = read('utf-8', true);
    } catch {
      text = read('windows-1252');
    }
  return text.replaceAll('\0', ''); // PostgreSQL refuses it
}

/** The rows of a .csv file, or of the first sheet of an .xlsx file, as text. */
export async function readTableFile(fileName: string, buffer: Buffer, maxRows: number): Promise<TableFile> {
  if (/\.(csv|txt)$/i.test(fileName)) {
    const all = allCsvRows(csvText(buffer)).flatMap((row, i) =>
      row.some(cell => cell.trim()) ? [{ row, number: i + 1 }] : [],
    );
    const read = all.slice(0, maxRows);
    return {
      rows: read.map(r => r.row.map(readStrictCell)),
      numbers: read.map(r => r.number),
      notRead: all.length - read.length,
    };
  }
  if (!/\.xlsx$/i.test(fileName)) throw new BadRequestException('Upload an .xlsx or .csv file');
  return oneWorkbook(async () => {
    await assertSafeWorkbook(buffer);
    const rows: string[][] = [];
    const numbers: number[] = [];
    let notRead = 0;
    try {
      // Row by row: loading a sheet whole takes many times its unpacked size.
      const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([firstSheet(buffer)]), {
        worksheets: 'emit',
        sharedStrings: 'cache',
        styles: 'cache', // tells a date from a number
        hyperlinks: 'ignore',
        entries: 'ignore',
      });
      for await (const sheet of reader) {
        for await (const row of sheet) {
          const values = Array.from((row.values as ExcelJS.CellValue[]).slice(1), cellText);
          if (!values.some(v => v.trim())) continue;
          if (rows.length < maxRows) {
            rows.push(values);
            numbers.push(row.number);
          } else notRead++;
        }
        break; // the first sheet only
      }
    } catch {
      throw new BadRequestException('This is not a readable .xlsx file');
    }
    return { rows, numbers, notRead };
  });
}

export type Cell = string | number | null;

/** An .xlsx file. Numbers stay numbers; text a spreadsheet would run as a formula stays text. */
export async function writeWorkbook(sheets: { name: string; rows: Cell[][] }[]): Promise<Buffer> {
  return oneWorkbook(async () => {
    // Row by row: built whole, 10,000 rows of 45 columns take 600 MB and stop the server for seconds.
    const stream = new PassThrough();
    const file = readAll(stream);
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useStyles: true });
    for (const { name, rows } of sheets) {
      const sheet = workbook.addWorksheet(name.replace(/[\\/*?:[\]]/g, ' ').slice(0, 31));
      for (const [i, cells] of rows.entries()) {
        const row = sheet.addRow(cells);
        if (i === 0) row.font = { bold: true };
        row.commit();
        if (i % 200 === 0) await nextTurn();
      }
      sheet.commit();
    }
    await workbook.commit();
    return file;
  });
}

/** A .csv file that Excel opens with the right letters. Numbers stay numbers; what starts like a formula gets a quote in front. */
export function writeCsv(rows: Cell[][]): Buffer {
  const cell = (value: Cell) =>
    value === null ? '' : typeof value === 'number' ? String(value) : `"${strictCell(value).replace(/"/g, '""')}"`;
  return Buffer.from('\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n', 'utf-8');
}
