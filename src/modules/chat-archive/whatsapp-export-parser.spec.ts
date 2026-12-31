import { readFileSync } from 'fs';
import { join } from 'path';
import { BadRequestException } from '@nestjs/common';
import { chatNameFromFile, parseWhatsAppExport, phoneFromName } from './whatsapp-export-parser';

describe('whatsapp-export-parser', () => {
  it('parses Android day-first 24h format into UTC (India time minus 5:30)', () => {
    const res = parseWhatsAppExport('31/12/2024, 21:41 - Asha: Hi');
    expect(res.authors).toEqual(['Asha']);
    expect(res.messages).toEqual([
      {
        seq: 1,
        sentAt: new Date('2024-12-31T16:11:00.000Z'),
        author: 'Asha',
        body: 'Hi',
        mediaName: null,
        isSystem: false,
      },
    ]);
  });

  it('parses month-first 12h format with narrow no-break space (U+202F) before PM', () => {
    const res = parseWhatsAppExport(
      '12/31/24, 9:41\u202FPM - Asha: Good evening\n12/31/24, 12:05\u202FAM - Vikram: Late note',
    );
    expect(res.messages[0].sentAt).toEqual(new Date('2024-12-31T16:11:00.000Z'));
    expect(res.messages[1].sentAt).toEqual(new Date('2024-12-30T18:35:00.000Z'));
    expect(res.authors).toEqual(['Asha', 'Vikram']);
  });

  it('parses iPhone bracket format with seconds and 12h AM/PM', () => {
    const res = parseWhatsAppExport('[31/12/24, 9:41:05 PM] Asha: Hi');
    expect(res.messages).toEqual([
      {
        seq: 1,
        sentAt: new Date('2024-12-31T16:11:05.000Z'),
        author: 'Asha',
        body: 'Hi',
        mediaName: null,
        isSystem: false,
      },
    ]);
  });

  it('joins multi-line messages, marks system lines, and keeps colons inside the body', () => {
    const input = [
      'ignored line before first message',
      '31/12/2024, 10:00 - Messages and calls are end-to-end encrypted. No one outside of this chat, not even WhatsApp, can read or listen to them.',
      '31/12/2024, 10:01 - Asha: Line one',
      'Line two',
      '31/12/2024, 10:02 - Asha: time: 5pm',
    ].join('\n');

    const res = parseWhatsAppExport(input);
    expect(res.messages).toHaveLength(3);
    expect(res.messages[0]).toMatchObject({
      seq: 1,
      author: null,
      isSystem: true,
      body: 'Messages and calls are end-to-end encrypted. No one outside of this chat, not even WhatsApp, can read or listen to them.',
    });
    expect(res.messages[1]).toMatchObject({
      seq: 2,
      author: 'Asha',
      isSystem: false,
      body: 'Line one\nLine two',
    });
    expect(res.messages[2]).toMatchObject({
      seq: 3,
      author: 'Asha',
      body: 'time: 5pm',
    });
    expect(res.authors).toEqual(['Asha']);
  });

  it('extracts mediaName for attached files and keeps <Media omitted> as null', () => {
    const input = [
      '31/12/2024, 11:00 - Asha: IMG-20241231-WA0001.jpg (file attached)',
      '31/12/2024, 11:01 - Vikram: \u200E<attached: 00000002-PHOTO-2024-12-31.png>',
      '31/12/2024, 11:02 - Asha: <Media omitted>',
    ].join('\n');

    const res = parseWhatsAppExport(input);
    expect(res.messages[0].mediaName).toBe('IMG-20241231-WA0001.jpg');
    expect(res.messages[1].mediaName).toBe('00000002-PHOTO-2024-12-31.png');
    expect(res.messages[2].mediaName).toBeNull();
    expect(res.messages[2].body).toBe('<Media omitted>');
  });

  it('reads ambiguous files (all date parts <= 12) as day-first', () => {
    const res = parseWhatsAppExport('05/06/2024, 14:30 - Asha: Meeting on 5 June');
    // 5 June 2024 14:30 IST = 09:00 UTC
    expect(res.messages[0].sentAt).toEqual(new Date('2024-06-05T09:00:00.000Z'));
  });

  it('keeps messages with impossible dates and sets sentAt to null', () => {
    const res = parseWhatsAppExport('32/13/2024, 10:00 - Asha: Still here');
    expect(res.messages).toHaveLength(1);
    expect(res.messages[0].sentAt).toBeNull();
    expect(res.messages[0].body).toBe('Still here');
  });

  it('rejects non-chat text and files exceeding 200,000 messages', () => {
    expect(() => parseWhatsAppExport('Hello world\nJust random notes')).toThrow(
      new BadRequestException('This does not look like a WhatsApp chat export'),
    );

    const line = '31/12/2024, 10:00 - Asha: hi\n';
    const huge = line.repeat(200_001);
    expect(() => parseWhatsAppExport(huge)).toThrow(
      new BadRequestException('Too many messages in one file (max 200,000)'),
    );
  });

  it('parses all three fixture files cleanly', () => {
    const dir = join(__dirname, '__fixtures__');
    const dmy = parseWhatsAppExport(readFileSync(join(dir, 'android-dmy.txt'), 'utf8'));
    const mdy = parseWhatsAppExport(readFileSync(join(dir, 'android-mdy-12h.txt'), 'utf8'));
    const iphone = parseWhatsAppExport(readFileSync(join(dir, 'iphone.txt'), 'utf8'));

    expect(dmy.messages.length).toBeGreaterThanOrEqual(10);
    expect(mdy.messages.length).toBeGreaterThanOrEqual(10);
    expect(iphone.messages.length).toBeGreaterThanOrEqual(10);
    expect(dmy.authors).toEqual(['Asha Mehta', 'Vikram Rao']);
    expect(mdy.authors).toEqual(['Asha Mehta', 'Vikram Rao']);
    expect(iphone.authors).toEqual(['Asha Mehta', 'Vikram Rao']);
  });

  it('derives chat names and phone numbers from file names', () => {
    expect(chatNameFromFile('WhatsApp Chat with Asha.txt')).toBe('Asha');
    expect(chatNameFromFile('/tmp/WhatsApp Chat - +91 98765 43210.zip')).toBe('+91 98765 43210');
    expect(chatNameFromFile('  .txt')).toBe('Chat');
    expect(phoneFromName('+91 98765 43210')).toBe('919876543210');
    expect(phoneFromName('9876543210')).toBe('919876543210');
    expect(phoneFromName('Asha')).toBeNull();
  });
});
