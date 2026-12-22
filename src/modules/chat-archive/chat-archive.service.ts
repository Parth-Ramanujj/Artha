import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import AdmZip from 'adm-zip';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { DataSource, In, LessThan, Repository } from 'typeorm';
import { createLogger } from '../../common/services/logger.service';
import { readEntryData } from '../plugins/plugin-installer';
import { ChatArchiveMessage } from './entities/chat-archive-message.entity';
import { ChatArchive } from './entities/chat-archive.entity';
import { chatNameFromFile, parseWhatsAppExport, phoneFromName, type ParsedLine } from './whatsapp-export-parser';
import { parseChatExcel } from './excel-import';

const MAX_TEXT_BYTES = 50 * 1024 * 1024;
// 1,000 rows x 9 columns stays under the bind-parameter limits of SQLite (32,766) and PostgreSQL (65,535).
const INSERT_CHUNK = 1000;
const ARCHIVE_CHUNK = 500;
const LOOKUP_CHUNK = 500;
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OLD_XLS_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0]);
/** Total unzipped size an Excel file may claim; ExcelJS inflates it all in memory. */
const MAX_EXCEL_UNZIPPED = 200 * 1024 * 1024;

/** An .xlsx is a zip holding xl/workbook.xml. Refuses one that would unzip to more than MAX_EXCEL_UNZIPPED. */
function isExcel(buffer: Buffer): boolean {
  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    return false;
  }
  if (!zip.getEntry('xl/workbook.xml')) return false;
  // shortcut: sizes are the ones the zip declares; a forged header could still lie. Inflate with a cap if abused.
  const total = zip.getEntries().reduce((n, e) => n + e.header.size, 0);
  if (total > MAX_EXCEL_UNZIPPED) throw new BadRequestException('File too large');
  return true;
}

export interface ChatArchiveView {
  id: string;
  chatName: string;
  phone: string | null;
  myName: string | null;
  fileName: string;
  messageCount: number;
  firstAt: Date | null;
  lastAt: Date | null;
  authors: string[];
  createdAt: Date;
  /** Set when one Excel file made several chats: how many were imported. */
  importedChats?: number;
}

interface NewArchive {
  chatName: string;
  phone: string | null;
  myName: string | null;
  fileName: string;
  authors: string[];
  messages: ParsedLine[];
}

export interface ChatArchiveMessageView {
  seq: number;
  sentAt: Date | null;
  author: string | null;
  body: string;
  mediaName: string | null;
  isSystem: boolean;
}

function toArchiveView(a: ChatArchive): ChatArchiveView {
  return {
    id: a.id,
    chatName: a.chatName,
    phone: a.phone,
    myName: a.myName,
    fileName: a.fileName,
    messageCount: a.messageCount,
    firstAt: a.firstAt,
    lastAt: a.lastAt,
    authors: a.authors,
    createdAt: a.createdAt,
  };
}

function extractTextFromZip(buffer: Buffer): string {
  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    throw new BadRequestException('No chat text (.txt) found in this zip');
  }

  const candidates = zip.getEntries().filter(entry => {
    if (entry.isDirectory) return false;
    const normalized = entry.entryName.replace(/\\/g, '/');
    return !normalized.split('/').includes('..');
  });

  const picked =
    candidates.find(e => path.posix.basename(e.entryName.replace(/\\/g, '/')) === '_chat.txt') ??
    candidates.find(e => e.entryName.toLowerCase().endsWith('.txt'));

  if (!picked) {
    throw new BadRequestException('No chat text (.txt) found in this zip');
  }

  if (picked.header.size > MAX_TEXT_BYTES) {
    throw new BadRequestException('File too large');
  }

  let data: Buffer;
  try {
    data = readEntryData(picked, MAX_TEXT_BYTES);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ERR_BUFFER_TOO_LARGE') {
      throw new BadRequestException('File too large');
    }
    throw new BadRequestException('No chat text (.txt) found in this zip');
  }

  if (data.length > MAX_TEXT_BYTES) {
    throw new BadRequestException('File too large');
  }
  return data.toString('utf8');
}

@Injectable()
export class ChatArchiveService {
  private readonly logger = createLogger('ChatArchiveService');

  constructor(
    @InjectRepository(ChatArchive, 'data') private readonly archives: Repository<ChatArchive>,
    @InjectRepository(ChatArchiveMessage, 'data') private readonly messagesRepo: Repository<ChatArchiveMessage>,
    @InjectDataSource('data') private readonly dataSource: DataSource,
  ) {}

  async importFile(businessId: string, file: { buffer: Buffer; originalname: string }): Promise<ChatArchiveView> {
    const fileName = file.originalname.replace(/^.*[/\\]/, '').slice(0, 255) || 'chat.txt';
    // Phones often drop or change the name when sharing, so the content decides, not the extension.
    const isZip = file.buffer.subarray(0, 4).equals(ZIP_MAGIC) || file.originalname.toLowerCase().endsWith('.zip');
    let text: string;

    if (isZip) {
      if (isExcel(file.buffer)) return this.importExcel(businessId, file.buffer, fileName);
      text = extractTextFromZip(file.buffer);
    } else if (file.buffer.subarray(0, 4).equals(OLD_XLS_MAGIC)) {
      throw new BadRequestException('This is an old .xls file: open it in Excel, save it as .xlsx, then import again');
    } else if (file.buffer.subarray(0, 8192).includes(0)) {
      // A NUL byte means a binary file (photo, PDF), not chat text.
      throw new BadRequestException('Upload the .txt or .zip from WhatsApp "Export chat", or the Excel from Artha');
    } else {
      if (file.buffer.length > MAX_TEXT_BYTES) {
        throw new BadRequestException('File too large');
      }
      text = file.buffer.toString('utf8');
    }

    const parsed = parseWhatsAppExport(text);
    const chatName = chatNameFromFile(file.originalname);
    const [saved] = await this.saveArchives(businessId, [
      {
        chatName,
        phone: phoneFromName(chatName),
        myName: null,
        fileName,
        authors: parsed.authors,
        messages: parsed.messages,
      },
    ]);
    if (!saved) throw new ConflictException('This chat was already imported');
    return saved;
  }

  /** Artha's own Excel export: one archive per contact. Chats already imported are skipped. */
  private async importExcel(businessId: string, buffer: Buffer, fileName: string): Promise<ChatArchiveView> {
    const chats = await parseChatExcel(buffer);
    const saved = await this.saveArchives(
      businessId,
      chats.map(c => ({ ...c, fileName })),
    );
    if (!saved.length) throw new ConflictException('These chats were already imported');
    const largest = saved.reduce((x, y) => (y.messageCount > x.messageCount ? y : x));
    return { ...largest, importedChats: saved.length };
  }

  /**
   * Saves archives and their messages in one transaction, with one look-up for duplicates and multi-row
   * inserts, so the number of database round trips does not grow with the number of chats (a remote
   * PostgreSQL pays each round trip). A chat imported before (same name, message count and first time)
   * is skipped.
   */
  private async saveArchives(businessId: string, chats: NewArchive[]): Promise<ChatArchiveView[]> {
    const stamp = (c: NewArchive) => {
      // A loop, not Math.min(...all): spreading 200,000 values overflows the call stack.
      let min = Infinity;
      let max = -Infinity;
      for (const m of c.messages) {
        const t = m.sentAt?.getTime();
        if (t === undefined) continue;
        if (t < min) min = t;
        if (t > max) max = t;
      }
      return { firstAt: min === Infinity ? null : new Date(min), lastAt: max === -Infinity ? null : new Date(max) };
    };
    const keyOf = (name: string, count: number, firstAt: Date | null) =>
      `${name}\u0000${count}\u0000${firstAt?.getTime() ?? ''}`;

    const names = [...new Set(chats.map(c => c.chatName))];
    const seen = new Set<string>();
    for (let i = 0; i < names.length; i += LOOKUP_CHUNK) {
      const rows = await this.archives.find({
        where: { businessId, chatName: In(names.slice(i, i + LOOKUP_CHUNK)) },
        select: { id: true, chatName: true, messageCount: true, firstAt: true },
      });
      for (const r of rows) seen.add(keyOf(r.chatName, r.messageCount, r.firstAt));
    }

    const now = new Date();
    const fresh: ChatArchive[] = [];
    const messages: Partial<ChatArchiveMessage>[] = [];
    for (const c of chats) {
      const { firstAt, lastAt } = stamp(c);
      const key = keyOf(c.chatName, c.messages.length, firstAt);
      if (seen.has(key)) continue;
      seen.add(key);
      const archive = this.archives.create({
        id: randomUUID(),
        businessId,
        chatName: c.chatName,
        phone: c.phone,
        myName: c.myName,
        fileName: c.fileName,
        messageCount: c.messages.length,
        firstAt,
        lastAt,
        authors: c.authors,
        createdAt: now,
      });
      fresh.push(archive);
      for (const m of c.messages) {
        messages.push({
          id: randomUUID(),
          archiveId: archive.id,
          businessId,
          seq: m.seq,
          sentAt: m.sentAt,
          author: m.author,
          body: m.body,
          mediaName: m.mediaName,
          isSystem: m.isSystem,
        });
      }
    }
    if (!fresh.length) return [];

    await this.dataSource.transaction(async manager => {
      for (let i = 0; i < fresh.length; i += ARCHIVE_CHUNK) {
        await manager
          .createQueryBuilder()
          .insert()
          .into(ChatArchive)
          .values(fresh.slice(i, i + ARCHIVE_CHUNK))
          .updateEntity(false)
          .execute();
      }
      for (let i = 0; i < messages.length; i += INSERT_CHUNK) {
        await manager
          .createQueryBuilder()
          .insert()
          .into(ChatArchiveMessage)
          .values(messages.slice(i, i + INSERT_CHUNK))
          .updateEntity(false)
          .execute();
      }
    });

    this.logger.log(
      `Imported ${fresh.length} chat archive(s) for business ${businessId} (${messages.length} messages)`,
    );
    return fresh.map(toArchiveView);
  }

  async list(
    businessId: string,
    opts: { search?: string; limit?: number; offset?: number } = {},
  ): Promise<{ items: ChatArchiveView[]; total: number }> {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
    const offset = Math.max(opts.offset ?? 0, 0);

    const qb = this.archives.createQueryBuilder('a').where('a.businessId = :businessId', { businessId });
    const term = opts.search?.trim();
    if (term) {
      const q = `%${term.toLowerCase().replace(/[!%_]/g, '!$&')}%`;
      qb.andWhere("(LOWER(a.chatName) LIKE :q ESCAPE '!' OR LOWER(COALESCE(a.phone, '')) LIKE :q ESCAPE '!')", { q });
    }

    const [rows, total] = await qb
      .orderBy('a.lastAt', 'DESC')
      .addOrderBy('a.createdAt', 'DESC')
      .skip(offset)
      .take(limit)
      .getManyAndCount();

    return { items: rows.map(toArchiveView), total };
  }

  async messages(
    businessId: string,
    id: string,
    opts: { beforeSeq?: number; limit?: number } = {},
  ): Promise<{ messages: ChatArchiveMessageView[]; olderFrom: number | null }> {
    const archive = await this.archives.findOne({ where: { id, businessId }, select: { id: true } });
    if (!archive) throw new NotFoundException('Chat not found');

    const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
    const rows = await this.messagesRepo.find({
      where: {
        archiveId: id,
        ...(opts.beforeSeq !== undefined ? { seq: LessThan(opts.beforeSeq) } : {}),
      },
      order: { seq: 'DESC' },
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit).reverse();
    const olderFrom = hasMore && page.length > 0 ? page[0].seq : null;

    return {
      messages: page.map(m => ({
        seq: m.seq,
        sentAt: m.sentAt,
        author: m.author,
        body: m.body,
        mediaName: m.mediaName,
        isSystem: m.isSystem,
      })),
      olderFrom,
    };
  }

  async update(
    businessId: string,
    id: string,
    dto: { myName?: string | null; phone?: string | null },
  ): Promise<ChatArchiveView> {
    const archive = await this.archives.findOne({ where: { id, businessId } });
    if (!archive) throw new NotFoundException('Chat not found');

    if (dto.myName !== undefined) {
      if (dto.myName !== null && !archive.authors.includes(dto.myName)) {
        throw new BadRequestException('Pick one of the names in this chat');
      }
      archive.myName = dto.myName;
    }

    if (dto.phone !== undefined) {
      archive.phone = dto.phone;
    }

    const saved = await this.archives.save(archive);
    return toArchiveView(saved);
  }

  async remove(businessId: string, id: string): Promise<void> {
    const archive = await this.archives.findOne({ where: { id, businessId }, select: { id: true } });
    if (!archive) throw new NotFoundException('Chat not found');

    await this.dataSource.transaction(async manager => {
      await manager.delete(ChatArchiveMessage, { archiveId: id, businessId });
      await manager.delete(ChatArchive, { id, businessId });
    });
  }
}
