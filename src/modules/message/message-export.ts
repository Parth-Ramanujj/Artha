import type { Writable } from 'stream';
import ExcelJS from 'exceljs';
import type { Repository } from 'typeorm';
import { Message, MessageDirection } from './entities/message.entity';

const PAGE = 1000;
/** Excel refuses a cell longer than this. */
const CELL_MAX = 32_767;

/** "919876543210@c.us" → "+91 98765 43210"; groups and other ids stay as they are. */
const number = (chatId: string) => {
  const m = /^(\d+)@(c\.us|s\.whatsapp\.net)$/.exec(chatId);
  if (!m) return chatId;
  const d = m[1];
  return d.length === 12 && d.startsWith('91') ? `+91 ${d.slice(2, 7)} ${d.slice(7)}` : `+${d}`;
};

/** Every stored message of one number as spreadsheet rows, read a page at a time. */
export async function* messageRows(
  messages: Repository<Message>,
  sessionId: string,
  page = PAGE,
): AsyncGenerator<unknown[]> {
  yield ['Date & time', 'Contact name', 'Number', 'Chat id', 'Direction', 'Type', 'Message', 'Status'];
  // shortcut: offset paging gets slower deep into a very large table; switch to (createdAt, id) keyset if exports time out.
  for (let skip = 0; ; skip += page) {
    const rows = await messages.find({
      where: { sessionId },
      select: {
        id: true,
        chatId: true,
        chatName: true,
        body: true,
        type: true,
        direction: true,
        status: true,
        timestamp: true,
        createdAt: true,
      },
      order: { createdAt: 'ASC', id: 'ASC' },
      skip,
      take: page,
    });
    for (const m of rows) {
      yield [
        m.timestamp ? new Date(m.timestamp * 1000) : m.createdAt,
        m.chatName ?? '',
        number(m.chatId),
        m.chatId,
        m.direction === MessageDirection.INCOMING ? 'Received' : 'Sent',
        m.type,
        (m.body ?? '').slice(0, CELL_MAX),
        m.status,
      ];
    }
    if (rows.length < page) break;
  }
}

/**
 * Streams every stored message of one number into a one-sheet .xlsx, so a big history never sits in
 * memory. Media files are not included, only their type and caption.
 */
export async function writeMessagesXlsx(
  messages: Repository<Message>,
  sessionId: string,
  out: Writable,
): Promise<void> {
  const book = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: false, useSharedStrings: false });
  const sheet = book.addWorksheet('Messages');
  for await (const row of messageRows(messages, sessionId)) sheet.addRow(row).commit();
  sheet.commit();
  await book.commit();
}
