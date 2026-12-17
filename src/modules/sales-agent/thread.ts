import { Repository } from 'typeorm';
import { KeyedMutationQueue } from '../../common/utils/keyed-mutation-queue';
import type { SalesConversation, ThreadEntry } from './entities/sales-agent.entity';

/** Runs `work` after everything queued earlier for `key`, and hands back its result or error. */
export function inOrder<T>(queue: KeyedMutationQueue, key: string, work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => queue.enqueue(key, () => work().then(resolve, reject)));
}

// shortcut: orders writes within this process only; several API servers would need a row lock here.
const writes = new KeyedMutationQueue();

/**
 * Adds one message to a prospect's chat. The thread is read and written in one short turn, so a send and a
 * reply at the same moment both stay. Returns the chat, or null when it already holds this `ref`.
 */
export function addToThread(
  conversations: Repository<SalesConversation>,
  to: Pick<SalesConversation, 'businessId' | 'prospectId' | 'channel'>,
  entry: Pick<ThreadEntry, 'from' | 'text' | 'ref'>,
): Promise<SalesConversation | null> {
  return inOrder(writes, to.prospectId, async () => {
    const conv =
      (await conversations.findOne({ where: { prospectId: to.prospectId } })) ??
      (await conversations.save(
        conversations.create({ ...to, thread: [], stage: 'initial_outreach', status: 'open' }),
      ));
    if (entry.ref && conv.thread.some(e => e.ref === entry.ref)) return null;
    conv.thread = [...conv.thread, { ...entry, at: new Date().toISOString(), channel: to.channel }];
    await conversations.update(conv.id, { thread: conv.thread });
    return conv;
  });
}
