import { BadRequestException } from '@nestjs/common';

export interface ParsedLine {
  seq: number;
  sentAt: Date | null;
  author: string | null;
  body: string;
  mediaName: string | null;
  isSystem: boolean;
}

export interface ParsedChat {
  messages: ParsedLine[];
  authors: string[];
}

const MAX_MESSAGES = 200_000;
const MAX_BODY_CHARS = 10_000;
const MAX_AUTHOR_CHARS = 100;
const MAX_CHAT_NAME_CHARS = 200;
const IST_OFFSET_MS = 330 * 60_000;

const ANDROID_LINE =
  /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4}),? (\d{1,2}):(\d{2})(?::(\d{2}))? ?([AaPp]\.? ?[Mm]\.?)? - (.*)$/;
const IPHONE_LINE =
  /^\[(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4}),? (\d{1,2}):(\d{2})(?::(\d{2}))? ?([AaPp]\.? ?[Mm]\.?)?\] (.*)$/;
const AUTHOR_REST = /^([^:]{1,100}): (.*)$/;
const MEDIA_FILE = /([\w-]+\.(?:jpe?g|png|webp|gif|mp4|3gp|opus|ogg|mp3|m4a|aac|pdf|docx?|xlsx?|pptx?|vcf|txt|zip))/i;

interface RawEntry {
  n1: number;
  n2: number;
  year: number;
  hour: number;
  minute: number;
  second: number;
  ampm?: string;
  author: string | null;
  body: string;
  isSystem: boolean;
}

function matchStartingLine(line: string): RawEntry | null {
  const m = ANDROID_LINE.exec(line) ?? IPHONE_LINE.exec(line);
  if (!m) return null;
  const [, d1, d2, yRaw, hRaw, minRaw, sRaw, ampm, rest] = m;
  const yNum = Number(yRaw);
  const year = yRaw.length <= 2 ? 2000 + yNum : yNum;
  const authorMatch = AUTHOR_REST.exec(rest);
  if (authorMatch) {
    return {
      n1: Number(d1),
      n2: Number(d2),
      year,
      hour: Number(hRaw),
      minute: Number(minRaw),
      second: sRaw ? Number(sRaw) : 0,
      ampm,
      author: authorMatch[1].slice(0, MAX_AUTHOR_CHARS),
      body: authorMatch[2],
      isSystem: false,
    };
  }
  return {
    n1: Number(d1),
    n2: Number(d2),
    year,
    hour: Number(hRaw),
    minute: Number(minRaw),
    second: sRaw ? Number(sRaw) : 0,
    ampm,
    author: null,
    body: rest,
    isSystem: true,
  };
}

function decideDayFirst(entries: RawEntry[]): boolean {
  if (entries.some(e => e.n1 > 12)) return true;
  if (entries.some(e => e.n2 > 12)) return false;
  return true;
}

function parseIndiaDate(entry: RawEntry, dayFirst: boolean): Date | null {
  const day = dayFirst ? entry.n1 : entry.n2;
  const month = dayFirst ? entry.n2 : entry.n1;
  let hour = entry.hour;

  if (entry.ampm) {
    const mer = entry.ampm.replace(/[\s.]/g, '').toUpperCase();
    if (hour < 1 || hour > 12) return null;
    if (mer === 'AM') {
      if (hour === 12) hour = 0;
    } else if (mer === 'PM') {
      if (hour < 12) hour += 12;
    }
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour < 0 || hour > 23 || entry.minute < 0 || entry.minute > 59 || entry.second < 0 || entry.second > 59) {
    return null;
  }

  const probe = new Date(Date.UTC(entry.year, month - 1, day, hour, entry.minute, entry.second));
  if (
    probe.getUTCFullYear() !== entry.year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day ||
    probe.getUTCHours() !== hour ||
    probe.getUTCMinutes() !== entry.minute ||
    probe.getUTCSeconds() !== entry.second
  ) {
    return null;
  }
  return new Date(probe.getTime() - IST_OFFSET_MS);
}

function extractMediaName(body: string): string | null {
  if (!body.includes('(file attached)') && !body.includes('<attached:')) return null;
  const match = MEDIA_FILE.exec(body);
  return match ? match[1] : null;
}

/** Parses an exported WhatsApp chat `.txt` file (Android or iPhone) into ordered lines and distinct authors. */
export function parseWhatsAppExport(text: string): ParsedChat {
  const cleaned = text
    .replace(/^\uFEFF/, '')
    .replace(/[\u200E\u200F\u202A-\u202E]/g, '')
    .replace(/[\u202F\u00A0]/g, ' ');
  const lines = cleaned.split(/\r?\n/);

  const raw: RawEntry[] = [];
  for (const line of lines) {
    const started = matchStartingLine(line);
    if (started) {
      if (raw.length >= MAX_MESSAGES) {
        throw new BadRequestException('Too many messages in one file (max 200,000)');
      }
      raw.push(started);
    } else if (raw.length > 0) {
      raw[raw.length - 1].body += `\n${line}`;
    }
  }

  if (raw.length === 0) {
    throw new BadRequestException('This does not look like a WhatsApp chat export');
  }

  const dayFirst = decideDayFirst(raw);
  const authorSet = new Set<string>();
  const messages: ParsedLine[] = raw.map((entry, idx) => {
    if (entry.author !== null) authorSet.add(entry.author);
    const body = entry.body.slice(0, MAX_BODY_CHARS);
    return {
      seq: idx + 1,
      sentAt: parseIndiaDate(entry, dayFirst),
      author: entry.author,
      body,
      mediaName: extractMediaName(body),
      isSystem: entry.isSystem,
    };
  });

  return { messages, authors: [...authorSet] };
}

/** Derives a display chat name from an exported WhatsApp file name. */
export function chatNameFromFile(fileName: string): string {
  const base = fileName
    .replace(/^.*[/\\]/, '')
    .replace(/\.(txt|zip)$/i, '')
    .trim();
  const match = /^WhatsApp Chat (?:with |- )(.+)$/i.exec(base);
  const picked = (match ? match[1] : base).trim().slice(0, MAX_CHAT_NAME_CHARS);
  return picked || 'Chat';
}

/** Extracts a normalized 10-15 digit phone number (prepending 91 to 10-digit Indian numbers) from a name, or null. */
export function phoneFromName(name: string): string | null {
  const stripped = name
    .trim()
    .replace(/[\s()-]/g, '')
    .replace(/^\+/, '');
  if (!/^\d{10,15}$/.test(stripped)) return null;
  return stripped.length === 10 ? `91${stripped}` : stripped;
}
