import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import AdmZip from 'adm-zip';
import { DataSource } from 'typeorm';
import { ChatArchiveService } from './chat-archive.service';
import { ChatArchiveMessage } from './entities/chat-archive-message.entity';
import { ChatArchive } from './entities/chat-archive.entity';

describe('ChatArchiveService', () => {
  let ds: DataSource;
  let service: ChatArchiveService;

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [ChatArchive, ChatArchiveMessage],
      synchronize: true,
    }).initialize();
    service = new ChatArchiveService(ds.getRepository(ChatArchive), ds.getRepository(ChatArchiveMessage), ds);
  });

  afterEach(async () => {
    await ds.destroy();
  });

  const sampleText = [
    '30/12/2024, 09:15 - Asha: Hello',
    '30/12/2024, 09:16 - Vikram: Hi there',
    '31/12/2024, 10:00 - Asha: Happy new year',
  ].join('\n');

  it('imports a .txt file, saves archive and messages, and rejects duplicates with 409', async () => {
    const archive = await service.importFile('biz-a', {
      buffer: Buffer.from(sampleText, 'utf8'),
      originalname: 'WhatsApp Chat with +91 98765 43210.txt',
    });

    expect(archive).toMatchObject({
      chatName: '+91 98765 43210',
      phone: '919876543210',
      myName: null,
      fileName: 'WhatsApp Chat with +91 98765 43210.txt',
      messageCount: 3,
      authors: ['Asha', 'Vikram'],
    });
    expect(await ds.getRepository(ChatArchiveMessage).count({ where: { archiveId: archive.id } })).toBe(3);

    await expect(
      service.importFile('biz-a', {
        buffer: Buffer.from(sampleText, 'utf8'),
        originalname: 'WhatsApp Chat with +91 98765 43210.txt',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('imports a .zip containing _chat.txt and rejects invalid zip or non-txt/zip extensions', async () => {
    const zip = new AdmZip();
    zip.addFile('IMG-1.jpg', Buffer.from('fake-img'));
    zip.addFile('_chat.txt', Buffer.from(sampleText, 'utf8'));

    const archive = await service.importFile('biz-a', {
      buffer: zip.toBuffer(),
      originalname: 'WhatsApp Chat with Asha.zip',
    });
    expect(archive.chatName).toBe('Asha');
    expect(archive.messageCount).toBe(3);

    const noTxtZip = new AdmZip();
    noTxtZip.addFile('photo.jpg', Buffer.from('fake'));
    await expect(
      service.importFile('biz-a', { buffer: noTxtZip.toBuffer(), originalname: 'no-chat.zip' }),
    ).rejects.toThrow(new BadRequestException('No chat text (.txt) found in this zip'));

    await expect(
      service.importFile('biz-a', { buffer: Buffer.from('not-a-zip'), originalname: 'broken.zip' }),
    ).rejects.toThrow(new BadRequestException('No chat text (.txt) found in this zip'));

    await expect(
      service.importFile('biz-a', { buffer: Buffer.from('%PDF-1.4'), originalname: 'chat.pdf' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('reads the file by its content when the phone dropped or changed the name', async () => {
    const noExt = await service.importFile('biz-a', {
      buffer: Buffer.from(sampleText, 'utf8'),
      originalname: 'WhatsApp Chat with Ravi',
    });
    expect(noExt.messageCount).toBe(3);

    const zip = new AdmZip();
    zip.addFile('_chat.txt', Buffer.from(sampleText, 'utf8'));
    const renamedZip = await service.importFile('biz-a', { buffer: zip.toBuffer(), originalname: 'document' });
    expect(renamedZip.messageCount).toBe(3);

    await expect(
      service.importFile('biz-a', { buffer: Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 1, 2]), originalname: 'scan.pdf' }),
    ).rejects.toThrow(new BadRequestException('Upload the .txt or .zip from WhatsApp "Export chat"'));
  });

  it('isolates list by businessId and searches by chatName or phone', async () => {
    await service.importFile('biz-a', {
      buffer: Buffer.from('30/12/2024, 09:15 - Asha: Hello', 'utf8'),
      originalname: 'WhatsApp Chat with Asha Mehta.txt',
    });
    await service.importFile('biz-a', {
      buffer: Buffer.from('31/12/2024, 10:00 - Vikram: Hi', 'utf8'),
      originalname: 'WhatsApp Chat with +91 98765 43210.txt',
    });
    await service.importFile('biz-b', {
      buffer: Buffer.from('31/12/2024, 11:00 - Meera: Hey', 'utf8'),
      originalname: 'WhatsApp Chat with Meera.txt',
    });

    const listA = await service.list('biz-a');
    expect(listA.total).toBe(2);
    expect(listA.items.map(i => i.chatName)).toEqual(['+91 98765 43210', 'Asha Mehta']);

    const byName = await service.list('biz-a', { search: 'asha' });
    expect(byName.total).toBe(1);
    expect(byName.items[0].chatName).toBe('Asha Mehta');

    const byPhone = await service.list('biz-a', { search: '9876543210' });
    expect(byPhone.total).toBe(1);
    expect(byPhone.items[0].phone).toBe('919876543210');

    const listB = await service.list('biz-b');
    expect(listB.total).toBe(1);
    expect(listB.items[0].chatName).toBe('Meera');
  });

  it('pages messages backwards with beforeSeq and olderFrom', async () => {
    const lines = Array.from({ length: 450 }, (_, i) => `30/12/2024, 09:15 - Asha: Msg ${i + 1}`).join('\n');
    const archive = await service.importFile('biz-a', {
      buffer: Buffer.from(lines, 'utf8'),
      originalname: 'WhatsApp Chat with Asha.txt',
    });

    const page1 = await service.messages('biz-a', archive.id);
    expect(page1.messages).toHaveLength(200);
    expect(page1.messages[0].seq).toBe(251);
    expect(page1.messages[199].seq).toBe(450);
    expect(page1.olderFrom).toBe(251);

    const page2 = await service.messages('biz-a', archive.id, { beforeSeq: page1.olderFrom! });
    expect(page2.messages).toHaveLength(200);
    expect(page2.messages[0].seq).toBe(51);
    expect(page2.messages[199].seq).toBe(250);
    expect(page2.olderFrom).toBe(51);

    const page3 = await service.messages('biz-a', archive.id, { beforeSeq: page2.olderFrom! });
    expect(page3.messages).toHaveLength(50);
    expect(page3.messages[0].seq).toBe(1);
    expect(page3.messages[49].seq).toBe(50);
    expect(page3.olderFrom).toBeNull();
  });

  it('enforces business ownership (404), validates myName, and deletes archive with messages', async () => {
    const archive = await service.importFile('biz-a', {
      buffer: Buffer.from(sampleText, 'utf8'),
      originalname: 'WhatsApp Chat with Asha.txt',
    });

    await expect(service.messages('biz-b', archive.id)).rejects.toThrow(NotFoundException);
    await expect(service.update('biz-b', archive.id, { myName: 'Asha' })).rejects.toThrow(NotFoundException);
    await expect(service.remove('biz-b', archive.id)).rejects.toThrow(NotFoundException);

    await expect(service.update('biz-a', archive.id, { myName: 'Stranger' })).rejects.toThrow(
      new BadRequestException('Pick one of the names in this chat'),
    );

    const updated = await service.update('biz-a', archive.id, { myName: 'Vikram', phone: '919999988888' });
    expect(updated.myName).toBe('Vikram');
    expect(updated.phone).toBe('919999988888');

    const cleared = await service.update('biz-a', archive.id, { myName: null });
    expect(cleared.myName).toBeNull();

    await service.remove('biz-a', archive.id);
    expect(await ds.getRepository(ChatArchive).count()).toBe(0);
    expect(await ds.getRepository(ChatArchiveMessage).count()).toBe(0);
  });
});
