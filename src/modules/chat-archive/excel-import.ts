import { BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import type { ParsedLine } from './whatsapp-export-parser';
import { phoneFromName } from './whatsapp-export-parser';

const MAX_ROWS = 200_000;
const MAX_BODY_CHARS = 10_000;
/** The author name of the business's own (sent) messages; "I am" is set to it. */
export const ME = 'Me';

export interface ExcelChat {
  chatName: string;
  phone: string | null;
  myName: string | null;
  authors: string[];
  messages: ParsedLine[];
}

const HEADERS = {
  date: ['date & time', 'date', 'time', 'sent at'],
  name: ['contact name', 'name', 'contact'],
  number: ['number', 'phone', 'phone number', 'mobile'],
  chatId: ['chat id'],
  direction: ['direction'],
  type: ['type'],
  message: ['message', 'text', 'body'],
} as const;

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map(r => r.text).join('');
    if ('text' in v) return String(v.text);
    if ('result' in v) return cellText(v.result);
    return '';
  }
  return String(v);
}

function cellDate(v: ExcelJS.CellValue): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  // An Excel serial day number (days since 1899-12-30).
  if (typeof v === 'number') return new Date(Math.round((v - 25569) * 86_400_000));
  const s = cellText(v).trim();
  const d = s ? new Date(s) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

/**
 * Reads the sheet Artha's "Export chats (Excel)" button makes (or any sheet with a Message column and a
 * Number, Chat id or Contact name column) as one chat per contact. Sent rows become the business's own
 * messages (author "Me"), received rows the contact's.
 */
export async function parseChatExcel(buffer: Buffer): Promise<ExcelChat[]> {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheet = book.worksheets[0];
  const header = (sheet?.getRow(1).values as ExcelJS.CellValue[] | undefined) ?? [];
  const col = (names: readonly string[]) => header.findIndex(v => names.includes(cellText(v).trim().toLowerCase()));
  const c = {
    date: col(HEADERS.date),
    name: col(HEADERS.name),
    number: col(HEADERS.number),
    chatId: col(HEADERS.chatId),
    direction: col(HEADERS.direction),
    type: col(HEADERS.type),
    message: col(HEADERS.message),
  };
  if (c.message < 1 || (c.number < 1 && c.chatId < 1 && c.name < 1)) {
    throw new BadRequestException(
      'This Excel needs a "Message" column and a "Number" or "Contact name" column, like the file from Artha\'s "Export chats (Excel)"',
    );
  }
  if (sheet.rowCount - 1 > MAX_ROWS) throw new BadRequestException('Too many messages in one file (max 200,000)');

  const at = (values: ExcelJS.CellValue[], i: number) => (i > 0 ? values[i] : undefined);
  const groups = new Map<
    string,
    { chatName: string; phone: string | null; rows: { at: Date | null; mine: boolean; body: string; i: number }[] }
  >();
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const v = row.values as ExcelJS.CellValue[];
    const name = cellText(at(v, c.name)).trim();
    const number = cellText(at(v, c.number)).trim();
    const chatId = cellText(at(v, c.chatId)).trim();
    const phone =
      phoneFromName(number) ??
      (/@(c\.us|s\.whatsapp\.net)$/.test(chatId) ? phoneFromName(chatId.replace(/@.*$/, '')) : null);
    const key = phone ?? (chatId || number || name);
    if (!key) return;
    const type = cellText(at(v, c.type)).trim();
    const text = cellText(at(v, c.message));
    const body = (text || (type && type !== 'text' ? `[${type}]` : '')).slice(0, MAX_BODY_CHARS);
    const g = groups.get(key) ?? { chatName: (name || number || chatId).slice(0, 200), phone, rows: [] };
    if (!groups.has(key)) groups.set(key, g);
    else if (name && g.chatName !== name && /^\+?[\d\s]+$/.test(g.chatName)) g.chatName = name.slice(0, 200);
    g.rows.push({
      at: cellDate(at(v, c.date)),
      mine: /^(sent|outgoing|out|me)$/i.test(cellText(at(v, c.direction)).trim()),
      body,
      i: rowNumber,
    });
  });
  if (!groups.size) throw new BadRequestException('No messages found in this Excel');

  return [...groups.values()].map(g => {
    const contact = (g.chatName === ME ? `${ME} (contact)` : g.chatName).slice(0, 100);
    const rows = g.rows.sort((a, b) => (a.at?.getTime() ?? Infinity) - (b.at?.getTime() ?? Infinity) || a.i - b.i);
    const authors = [...(rows.some(r => !r.mine) ? [contact] : []), ...(rows.some(r => r.mine) ? [ME] : [])];
    return {
      chatName: g.chatName,
      phone: g.phone,
      myName: authors.includes(ME) ? ME : null,
      authors,
      messages: rows.map((r, idx) => ({
        seq: idx + 1,
        sentAt: r.at,
        author: r.mine ? ME : contact,
        body: r.body,
        mediaName: null,
        isSystem: false,
      })),
    };
  });
}
