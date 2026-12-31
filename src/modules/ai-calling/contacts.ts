import ExcelJS from 'exceljs';
import { promisify } from 'util';
import { inflateRaw } from 'zlib';
import { limiter } from '../../common/utils/limiter';
import { parseCsv } from '../../common/utils/csv';
import { validateAnswer } from '../workflow/workflow-executor.service';

export interface CallContact {
  phone: string;
  name: string | null;
  /** The person's own business, from a call list. */
  company?: string | null;
  /** What their business does, from a call list. */
  about?: string | null;
  /** Notes for this one call, on top of the agent's script. */
  briefing?: string | null;
}

export interface ParsedContacts {
  contacts: CallContact[];
  invalid: number;
  duplicates: number;
  /** Rows past the limit, which were left out. */
  notRead: number;
}

const MAX_ROWS = 10_000;
// A 10,000-row sheet unpacks to a few MB; the parser needs many times the unpacked size in memory.
const MAX_UNPACKED_BYTES = 25 * 1024 * 1024;
const inflate = promisify(inflateRaw);
/** One workbook at a time, so several big ones together cannot fill the memory either. */
const oneWorkbook = limiter(1, 10);
const PHONE_HEADERS =
  /^(phone|mobile|number|contact|whatsapp|cell|tel|phone ?no|mobile ?no|મોબાઇલ|મોબાઈલ|ફોન|નંબર|मोबाइल|फोन|फ़ोन|नंबर)/i;
// Tested before the name: "Business Name" is the business, not the person.
const COMPANY_HEADERS =
  /^(business|company|shop|firm|store|business ?name|company ?name|shop ?name|firm ?name|dukan|dhandho|વ્યવસાય|ધંધો|દુકાન|दुकान|व्यवसाय|कंपनी)$/i;
const ABOUT_HEADERS =
  /^(description|about|details?|notes?|business ?description|about ?business|વિગત|વર્ણન|विवरण|जानकारी)$/i;
const NAME_HEADERS = /\bname\b|^(name|full ?name|customer|client|first ?name|નામ|नाम)/i;

/** E.164 for a number written any common way: 98765 43210, 098765-43210, +91 98765 43210, 919876543210. */
export function toE164(raw: string | number | null | undefined): string | null {
  const text = String(raw ?? '')
    .replace(/\.0+$/, '')
    .trim()
    // Excel writes a long number as 9.1987654321E+11; with fewer digits than a phone number, some are lost for good.
    .replace(/^\d\.(\d{8,})E\+?\d{1,2}$/i, number => String(Number(number)));
  if (!text) return null;
  const digits = validateAnswer('phone', /^\d{12,15}$/.test(text) && !text.startsWith('91') ? `+${text}` : text);
  return digits ? `+${digits}` : null;
}

export { maskPhones } from '../../common/utils/mask-phones';

/** The WhatsApp chat id for an E.164 number. */
export function chatIdFor(e164: string): string {
  return `${e164.replace(/\D/g, '')}@c.us`;
}

function cellText(value: ExcelJS.CellValue): string {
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

/** Picks the phone and name columns from a header row, or by looking at the values when there is none. */
export function contactsFromRows(rows: string[][]): ParsedContacts {
  const header = rows[0] ?? [];
  const validIn = (sample: string[][], col: number) => sample.filter(r => toE164(r[col])).length;
  // "Contact Name" also starts like a phone header; of several phone columns, the one with the most numbers wins.
  let phoneCol = header
    .map((h, col) => ({ col, title: h.trim() }))
    .filter(({ title }) => PHONE_HEADERS.test(title) && !NAME_HEADERS.test(title))
    .map(({ col }) => ({ col, valid: validIn(rows.slice(1, 51), col) }))
    .reduce((best, c) => (c.valid > best.valid ? c : best), { col: -1, valid: -1 }).col;
  const hasHeader = phoneCol >= 0;
  const companyCol = hasHeader ? header.findIndex(h => COMPANY_HEADERS.test(h.trim())) : -1;
  const aboutCol = hasHeader ? header.findIndex(h => ABOUT_HEADERS.test(h.trim())) : -1;
  let nameCol = header.findIndex((h, col) => col !== companyCol && NAME_HEADERS.test(h.trim()));
  const body = hasHeader ? rows.slice(1) : rows;
  if (!hasHeader) {
    const width = Math.max(0, ...body.slice(0, 20).map(r => r.length));
    let best = -1;
    let bestScore = 0;
    for (let col = 0; col < width; col++) {
      const score = validIn(body.slice(0, 20), col);
      if (score > bestScore) {
        best = col;
        bestScore = score;
      }
    }
    phoneCol = best;
    nameCol = phoneCol >= 0 ? (body[0]?.findIndex((v, i) => i !== phoneCol && /\p{L}/u.test(v ?? '')) ?? -1) : -1;
  }

  const seen = new Set<string>();
  const contacts: CallContact[] = [];
  let invalid = 0;
  let duplicates = 0;
  for (const row of body.slice(0, MAX_ROWS)) {
    const phone = phoneCol >= 0 ? toE164(row[phoneCol]) : null;
    if (!phone) {
      invalid++;
      continue;
    }
    if (seen.has(phone)) {
      duplicates++;
      continue;
    }
    seen.add(phone);
    const cell = (col: number, max: number) => (col >= 0 ? (row[col] ?? '').trim().slice(0, max) : '') || null;
    const contact: CallContact = { phone, name: cell(nameCol, 120) };
    // Only when the file has the column, so plain lists keep their old shape.
    if (companyCol >= 0) contact.company = cell(companyCol, 120);
    if (aboutCol >= 0) contact.about = cell(aboutCol, 500);
    contacts.push(contact);
  }
  return { contacts, invalid, duplicates, notRead: Math.max(0, body.length - MAX_ROWS) };
}

/**
 * Refuses a workbook that unpacks to far more than a contact list needs: it would use up the memory of the
 * whole server. The parts are really unpacked, up to the limit, because the sizes a zip declares can be false.
 */
async function assertSafeWorkbook(zip: Buffer): Promise<void> {
  const unreadable = new Error('This is not a readable .xlsx file');
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0 || end + 22 > zip.length) throw unreadable;
  let pos = zip.readUInt32LE(end + 16);
  // The list of parts must end where the end record starts, so the parser reads the same parts as we do.
  if (pos + zip.readUInt32LE(end + 12) !== end) throw unreadable;
  let left = MAX_UNPACKED_BYTES;
  while (pos < end) {
    if (pos + 46 > end || zip.readUInt32LE(pos) !== 0x02014b50) throw unreadable;
    const method = zip.readUInt16LE(pos + 10);
    const packed = zip.readUInt32LE(pos + 20);
    const local = zip.readUInt32LE(pos + 42);
    if ((method !== 0 && method !== 8) || local + 30 > zip.length) throw unreadable;
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (start + packed > zip.length) throw unreadable;
    if (method === 0) {
      left -= packed;
    } else {
      try {
        left -= (await inflate(zip.subarray(start, start + packed), { maxOutputLength: Math.max(1, left) })).length;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ERR_BUFFER_TOO_LARGE') throw unreadable;
        left = -1;
      }
    }
    if (left < 0) throw new Error('This workbook is too large. Save only the phone and name columns, or upload a .csv');
    pos += 46 + zip.readUInt16LE(pos + 28) + zip.readUInt16LE(pos + 30) + zip.readUInt16LE(pos + 32);
  }
}

/** Reads numbers (and names) from an .xlsx or .csv upload. */
export async function parseContactsFile(fileName: string, buffer: Buffer): Promise<ParsedContacts> {
  if (/\.xlsx$/i.test(fileName)) {
    return oneWorkbook(async () => {
      await assertSafeWorkbook(buffer);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
      const sheet = workbook.worksheets[0];
      if (!sheet) return { contacts: [], invalid: 0, duplicates: 0, notRead: 0 };
      const rows: string[][] = [];
      let extra = 0;
      sheet.eachRow({ includeEmpty: false }, row => {
        if (rows.length > MAX_ROWS) {
          extra++;
          return;
        }
        const values = row.values as ExcelJS.CellValue[];
        rows.push(values.slice(1).map(cellText));
      });
      const parsed = contactsFromRows(rows);
      return { ...parsed, notRead: parsed.notRead + extra };
    });
  }
  if (/\.(csv|txt)$/i.test(fileName)) {
    const text = buffer.toString('utf-8');
    return contactsFromRows(parseCsv(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text));
  }
  throw new Error('Upload an .xlsx or .csv file');
}

/** What the agent is told about one person of a call list; null when the list says nothing of their business. */
export function listBriefing(company: string | null | undefined, about: string | null | undefined): string | null {
  const parts = [
    company?.trim() ? `This person runs: ${company.trim()}.` : null,
    about?.trim() ? `About their business: ${about.trim()}.` : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return [...parts, 'Talk about how we can help this kind of business, in words that fit it.'].join(' ');
}
