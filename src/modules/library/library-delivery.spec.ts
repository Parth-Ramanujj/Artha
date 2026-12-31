import { LibraryService } from './library.service';
import type { LibraryRun } from './entities/library.entity';

/** A service with one saved post; `send` decides what happens for each chat. */
function setup(send: (chatId: string) => Promise<unknown>) {
  const saved: LibraryRun[] = [];
  const runs = {
    create: (r: object) => ({ ...r }),
    save: (r: LibraryRun) => {
      if (!saved.includes(r)) saved.push(Object.assign(r, { id: `run${saved.length}` }));
      return Promise.resolve(r);
    },
    update: () => Promise.resolve(),
  };
  const item = { id: 'i', title: 'Offer', type: 'text', text: 'Hi', useCount: 0 };
  const service = new LibraryService(
    { findOne: () => Promise.resolve(item), update: () => Promise.resolve() } as never,
    {} as never,
    runs as never,
    {
      findOne: ({ where }: { where: { id: string } }) => Promise.resolve(where.id === 'mine' ? { id: 'mine' } : null),
    } as never,
    {} as never,
    { sendText: (_s: string, m: { chatId: string }) => send(m.chatId) } as never,
    { postTextStatus: () => Promise.resolve() } as never,
    { isOptedOut: (_b: string, _s: string, id: string) => Promise.resolve(id.startsWith('910000')) } as never,
    {} as never,
    {} as never,
  );
  return { service, saved };
}
const post = (service: LibraryService, chatIds: string[], sessionId = 'mine') =>
  service.postNow('b', 'i', { sessionId, postToStatus: false, chatIds });

describe('library post now', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('counts sent, skipped and failed chats and names the failed ones for a retry', async () => {
    const { service } = setup(id =>
      id.startsWith('919999999992') ? Promise.reject(new Error('not on WhatsApp')) : Promise.resolve(),
    );
    const result = post(service, ['919999999991', '919999999992', '910000000000']);
    await jest.advanceTimersByTimeAsync(4_000);
    expect(await result).toMatchObject({
      sent: 1,
      failed: 1,
      skipped: 1,
      running: false,
      failedChatIds: ['919999999992@c.us'],
    });
  });

  it('answers a long post quickly and finishes it in the background', async () => {
    const { service, saved } = setup(() => Promise.resolve());
    const result = post(
      service,
      Array.from({ length: 20 }, (_, i) => `9199999999${i + 10}`),
    );
    await jest.advanceTimersByTimeAsync(8_500);
    const early = await result;
    expect(early.running).toBe(true);
    expect(early.sent).toBeLessThan(20);
    await jest.advanceTimersByTimeAsync(40_000);
    expect(saved[0]).toMatchObject({ sent: 20, running: false });
  });

  it("refuses another business's number", async () => {
    await expect(post(setup(() => Promise.resolve()).service, ['919999999991'], 'theirs')).rejects.toThrow(
      'does not belong',
    );
  });
});
