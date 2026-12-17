import { GrowthInboundService } from './growth-inbound.service';
import { GrowthService } from './growth.service';
import type { IncomingMessage } from '../../engine/interfaces/whatsapp-engine.interface';

/** Sends STOP to a business whose saved Growth settings are `settings`; null = it never opened that page. */
async function stop(settings: { autoStopEnabled: boolean } | null) {
  const hooks: Record<string, (ctx: object) => Promise<{ continue: boolean }>> = {};
  const saved: Array<{ status: string }> = [];
  const replies: string[] = [];
  const service = new GrowthInboundService(
    { register: (id: string, _event: string, fn: (typeof hooks)[string]) => ((hooks[id] = fn), id) } as never,
    { findOne: () => Promise.resolve(settings) } as never,
    {} as never,
    { findOne: () => Promise.resolve({ id: 's', businessId: 'b' }) } as never,
    {
      find: () => Promise.resolve([]),
      create: (c: object) => c,
      save: (c: { status: string }) => Promise.resolve(saved.push(c)),
    } as never,
    {} as never,
    {
      getOrCreateConversation: () => Promise.resolve({ id: 'c', tags: [] }),
      updateConversation: () => Promise.resolve(),
    } as never,
    { sendText: (_s: string, m: { text: string }) => Promise.resolve(replies.push(m.text)) } as never,
    {} as never,
    { idsOf: (_s: string, chatId: string) => Promise.resolve([chatId]) } as never,
  );
  service.onModuleInit();
  const data = {
    id: 'm',
    chatId: '919999999991@c.us',
    from: '919999999991@c.us',
    body: 'Stop.',
    type: 'text',
    kind: 'individual',
    timestamp: Math.floor(Date.now() / 1000),
  } as unknown as IncomingMessage;
  const result = await hooks['growth-stop']({ sessionId: 's', data });
  return { saved, replies, claimed: !result.continue };
}

describe('auto-STOP', () => {
  it('is on for a business that never opened the Growth page', async () => {
    const r = await stop(null);
    expect(r.saved).toEqual([expect.objectContaining({ businessId: 'b', status: 'opted_out' })]);
    expect(r.replies).toHaveLength(1);
    expect(r.claimed).toBe(true);
  });

  it('stays off for a business that turned it off', async () => {
    expect(await stop({ autoStopEnabled: false })).toEqual({ saved: [], replies: [], claimed: false });
  });

  it('is on in newly created settings', async () => {
    const repo = {
      findOne: () => Promise.resolve(null),
      create: (s: object) => s,
      save: (s: object) => Promise.resolve(s),
    };
    const service = new (GrowthService as unknown as new (...deps: unknown[]) => GrowthService)(
      ...Array<unknown>(8).fill(repo),
    );
    expect((await service.getSettings('b')).autoStopEnabled).toBe(true);
  });
});
