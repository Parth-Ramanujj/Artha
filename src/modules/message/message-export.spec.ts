import { messageRows } from './message-export';
import { MessageDirection } from './entities/message.entity';

const msg = (i: number, extra: Record<string, unknown> = {}) => ({
  id: `m${i}`,
  chatId: '919876543210@c.us',
  chatName: 'Asha',
  body: `hello ${i}`,
  type: 'text',
  direction: MessageDirection.INCOMING,
  status: 'read',
  timestamp: 1_790_000_000 + i,
  createdAt: new Date(),
  ...extra,
});

describe('messageRows (chat export to Excel)', () => {
  it('reads every message of the number page by page, in plain columns', async () => {
    const all = [msg(1), msg(2), msg(3, { direction: MessageDirection.OUTGOING, body: 'x'.repeat(40_000) })];
    const find = jest.fn(({ skip, take }: { skip: number; take: number; where?: unknown }) =>
      Promise.resolve(all.slice(skip, skip + take)),
    );
    const rows: unknown[][] = [];
    for await (const r of messageRows({ find } as never, 's1', 2)) rows.push(r);

    expect(find.mock.calls[0][0].where).toEqual({ sessionId: 's1' });
    expect(rows).toHaveLength(4);
    expect(rows[1].slice(1, 5)).toEqual(['Asha', '+91 98765 43210', '919876543210@c.us', 'Received']);
    expect(rows[3][4]).toBe('Sent');
    expect(String(rows[3][6]).length).toBe(32_767);
  });
});
