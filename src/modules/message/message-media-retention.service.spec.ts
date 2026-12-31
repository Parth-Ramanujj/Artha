import { DataSource } from 'typeorm';
import { Message } from './entities/message.entity';
import { MessageMediaRetentionService } from './message-media-retention.service';

describe('MessageMediaRetentionService.stripOlderThan', () => {
  let ds: DataSource;
  let svc: MessageMediaRetentionService;

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [Message], synchronize: true });
    await ds.initialize();
    svc = new MessageMediaRetentionService(ds.getRepository(Message));
  });
  afterEach(() => ds.destroy());

  const add = async (waMessageId: string, ageDays: number, metadata: Record<string, unknown>): Promise<string> => {
    const repo = ds.getRepository(Message);
    const row = await repo.save(
      repo.create({
        sessionId: 's',
        waMessageId,
        chatId: 'c',
        from: 'a',
        to: 'b',
        body: 'hi',
        type: 'image',
        metadata,
      }),
    );
    const at = new Date(Date.now() - ageDays * 86400000).toISOString().replace('T', ' ').replace('Z', '');
    await ds.query(`UPDATE messages SET createdAt = ? WHERE id = ?`, [at, row.id]);
    return row.id;
  };

  it('drops the base64 copy from old rows only and keeps the rest of the metadata', async () => {
    const old = await add('1', 10, { media: { mimetype: 'image/png', filename: 'a.png', data: 'QUJD' }, x: 1 });
    const fresh = await add('2', 1, { media: { mimetype: 'image/png', data: 'QUJD' } });
    const noMedia = await add('3', 10, { data: 'not media' });

    expect(await svc.stripOlderThan(7)).toBe(1);

    const repo = ds.getRepository(Message);
    expect((await repo.findOneByOrFail({ id: old })).metadata).toEqual({
      media: { mimetype: 'image/png', filename: 'a.png', omitted: true },
      x: 1,
    });
    expect((await repo.findOneByOrFail({ id: fresh })).metadata).toEqual({
      media: { mimetype: 'image/png', data: 'QUJD' },
    });
    expect((await repo.findOneByOrFail({ id: noMedia })).metadata).toEqual({ data: 'not media' });
    expect(await svc.stripOlderThan(7)).toBe(0);
  });
});
