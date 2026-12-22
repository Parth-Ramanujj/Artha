import { DataSource } from 'typeorm';
import { AddChatArchives1793730000000 } from './migrations/1793730000000-AddChatArchives';
import { ChatArchive } from '../modules/chat-archive/entities/chat-archive.entity';
import { ChatArchiveMessage } from '../modules/chat-archive/entities/chat-archive-message.entity';

describe('AddChatArchives migration', () => {
  it('creates tables the entities can read and write, and drops them cleanly on down', async () => {
    const ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [ChatArchive, ChatArchiveMessage],
      migrations: [],
    });
    await ds.initialize();
    const qr = ds.createQueryRunner();

    await new AddChatArchives1793730000000().up(qr);
    await new AddChatArchives1793730000000().up(qr); // idempotent

    const archive = await ds.getRepository(ChatArchive).save({
      businessId: 'biz-1',
      chatName: 'Asha',
      phone: '919876543210',
      myName: 'Vikram',
      fileName: 'WhatsApp Chat with Asha.txt',
      messageCount: 1,
      firstAt: new Date('2024-12-31T16:11:00.000Z'),
      lastAt: new Date('2024-12-31T16:11:00.000Z'),
      authors: ['Asha', 'Vikram'],
    });
    const loaded = await ds.getRepository(ChatArchive).findOneByOrFail({ id: archive.id });
    expect(loaded.authors).toEqual(['Asha', 'Vikram']);
    expect(loaded.firstAt).toEqual(new Date('2024-12-31T16:11:00.000Z'));

    const msg = {
      archiveId: archive.id,
      businessId: 'biz-1',
      seq: 1,
      sentAt: new Date('2024-12-31T16:11:00.000Z'),
      author: 'Asha',
      body: 'Hi',
      mediaName: null,
      isSystem: false,
    };
    await ds.getRepository(ChatArchiveMessage).save(msg);
    await expect(ds.getRepository(ChatArchiveMessage).insert(msg)).rejects.toThrow();

    await new AddChatArchives1793730000000().down(qr);
    expect(await qr.hasTable('chat_archive_messages')).toBe(false);
    expect(await qr.hasTable('chat_archives')).toBe(false);
    await ds.destroy();
  });
});
