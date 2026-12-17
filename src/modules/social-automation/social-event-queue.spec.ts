import { DataSource } from 'typeorm';
import { AddSocialEvents1792500000000 } from '../../database/migrations/1792500000000-AddSocialEvents';
import { SocialEvent } from './entities/social-automation.entity';
import { SocialEventQueueService } from './social-event-queue.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const settle = () => new Promise(r => setTimeout(r, 30));

describe('SocialEventQueueService', () => {
  let ds: DataSource;
  const social = { handleIncomingComment: jest.fn() };
  const inbox = { handleIncomingMessage: jest.fn() };
  const logs = { update: jest.fn(() => Promise.resolve()) };
  const queue = () =>
    new SocialEventQueueService(ds.getRepository(SocialEvent), logs as never, social as never, inbox as never);
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
  const left = () => ds.getRepository(SocialEvent).count();

  beforeEach(async () => {
    jest.resetAllMocks();
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [SocialEvent] });
    await ds.initialize();
    const qr = ds.createQueryRunner();
    await new AddSocialEvents1792500000000().up(qr);
    await new AddSocialEvents1792500000000().up(qr); // idempotent
  });
  afterEach(() => ds.destroy());

  it('handles an event at once and forgets it', async () => {
    await queue().accept([{ commentId: 'c1' } as never], []);
    await settle();
    expect(social.handleIncomingComment).toHaveBeenCalledWith({ commentId: 'c1' });
    expect(await left()).toBe(0);
  });

  it('an event the old process never finished is handled after a restart', async () => {
    inbox.handleIncomingMessage.mockReturnValueOnce(new Promise(() => undefined)); // the process dies here
    await queue().accept([], [{ mid: 'm1' } as never]);
    await settle();
    expect(await left()).toBe(1);
    inbox.handleIncomingMessage.mockResolvedValue(null);
    const restarted = queue();
    await restarted.tick(later(1)); // too early: it may still be running
    expect(inbox.handleIncomingMessage).toHaveBeenCalledTimes(1);
    await restarted.tick(later(6));
    expect(inbox.handleIncomingMessage).toHaveBeenLastCalledWith({ mid: 'm1' }, { again: true, last: false });
    expect(await left()).toBe(0);
  });

  it('gives up after five more tries, and says so on the last one', async () => {
    inbox.handleIncomingMessage.mockRejectedValue(new Error('AI down'));
    const q = queue();
    await q.accept([], [{ mid: 'm1' } as never]);
    await settle();
    for (let i = 1; i <= 6; i++) await q.tick(later(i * 6));
    expect(inbox.handleIncomingMessage).toHaveBeenCalledTimes(6);
    expect(inbox.handleIncomingMessage).toHaveBeenLastCalledWith({ mid: 'm1' }, { again: true, last: true });
    expect(await left()).toBe(0);
  });
});
