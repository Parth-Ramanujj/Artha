import { DataSource } from 'typeorm';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { FollowupController } from './followup.controller';
import { FollowupService } from './followup.service';
import { FollowupRule, FollowupTrigger } from './entities/followup-rule.entity';
import { FollowupAttempt } from './entities/followup-attempt.entity';
import { Conversation, ConversationStatus } from './entities/conversation.entity';
import { Deal, DealStage } from './entities/deal.entity';
import { BusinessService } from '../business/business.service';

describe('follow-ups reach only the right people (SQLite)', () => {
  let ds: DataSource;
  let service: FollowupService;
  let controller: FollowupController;
  const now = new Date('2026-10-19T10:00:00Z');
  const DAY = 1440;
  const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);
  const send = jest.fn().mockResolvedValue({ id: 'm' });
  const sentTo = () => (send.mock.calls as unknown[][]).map(c => c[0]).sort();

  const addRule = (extra: Partial<FollowupRule> = {}) =>
    ds.getRepository(FollowupRule).save({
      businessId: 'A',
      name: 'r',
      trigger: FollowupTrigger.CONVERSATION_IDLE,
      message: 'hi',
      delayMinutes: 60,
      maxAttempts: 1,
      cooldownMinutes: 60,
      createdAt: minutesAgo(30 * DAY),
      ...extra,
    });
  const addChat = (businessId: string, chatId: string, idleMinutes = 120) =>
    ds.getRepository(Conversation).save({
      businessId,
      sessionId: `num-${businessId}`,
      chatId,
      status: ConversationStatus.OPEN,
      lastMessageAt: minutesAgo(idleMinutes),
      lastInboundAt: minutesAgo(idleMinutes + 10),
    });

  beforeEach(async () => {
    send.mockClear();
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [FollowupRule, FollowupAttempt, Conversation, Deal],
      synchronize: true,
    });
    await ds.initialize();
    const numbers: Record<string, string | null> = { 'num-A': 'A', 'num-B': 'B', 'num-owner': null };
    const business = new BusinessService(
      { findOne: () => Promise.resolve({ id: 'owner', slug: 'default' }) } as never,
      {} as never,
      {} as never,
      {
        findOne: ({ where }: { where: { id: string } }) =>
          Promise.resolve(where.id in numbers ? { id: where.id, businessId: numbers[where.id] } : null),
      } as never,
    );
    service = new FollowupService(
      ds.getRepository(FollowupRule),
      ds.getRepository(FollowupAttempt),
      ds.getRepository(Conversation),
      { get: () => ({ sendTextMessage: send }) } as never,
      undefined,
      business,
    );
    controller = new FollowupController(service, business);
  });
  afterEach(() => ds.destroy());

  describe('sending by hand', () => {
    const body = (c: Conversation, extra = {}) => ({
      conversationId: c.id,
      sessionId: c.sessionId,
      chatId: c.chatId,
      message: 'hi',
      ...extra,
    });

    it('sends in a chat of the caller, also for the super admin', async () => {
      const mine = await addChat('A', '911111111111@c.us');
      await expect(controller.sendFollowup({ businessId: 'A' } as never, body(mine))).resolves.toEqual({
        success: true,
      });
      await expect(controller.sendFollowup({} as never, body(mine))).resolves.toEqual({ success: true });
    });

    it('refuses another business’s number, a number outside the key, and a chat that is not the caller’s', async () => {
      const mine = await addChat('A', '911111111111@c.us');
      const theirs = await addChat('B', '922222222222@c.us');
      const key = { businessId: 'A' } as never;
      await expect(controller.sendFollowup(key, body(mine, { sessionId: 'num-B' }))).rejects.toThrow(
        ForbiddenException,
      );
      await expect(controller.sendFollowup(key, body(theirs))).rejects.toThrow(ForbiddenException);
      await expect(
        controller.sendFollowup({ businessId: 'A', allowedSessions: ['num-other'] } as never, body(mine)),
      ).rejects.toThrow(ForbiddenException);
      await expect(controller.sendFollowup(key, body(mine, { chatId: '919999999999@c.us' }))).rejects.toThrow(
        NotFoundException,
      );
      expect(send).not.toHaveBeenCalled();
    });
  });

  it('a rule saved without a business reaches only the owner’s own chats', async () => {
    await addRule({ businessId: '' });
    await addChat('owner', '911111111111@c.us');
    await addChat('default', '912222222222@c.us');
    await addChat('A', '913333333333@c.us');
    await service.runScheduler(now);
    expect(sentTo()).toEqual(['911111111111@c.us', '912222222222@c.us']);
  });

  it('a customer rule never reaches the owner’s chats', async () => {
    await addRule();
    await addChat('default', '912222222222@c.us');
    await addChat('A', '913333333333@c.us');
    await service.runScheduler(now);
    expect(sentTo()).toEqual(['913333333333@c.us']);
  });

  it('a new rule leaves chats alone that were already quiet before it', async () => {
    await addRule({ createdAt: minutesAgo(30) });
    await addChat('A', '911111111111@c.us', 80); // still within the delay when the rule was made
    await addChat('A', '912222222222@c.us', 365 * DAY);
    await service.runScheduler(now);
    expect(sentTo()).toEqual(['911111111111@c.us']);
  });

  it('a rule resumed after a long pause does not message everyone it missed', async () => {
    await addRule({ createdAt: minutesAgo(200 * DAY) });
    await addChat('A', '911111111111@c.us', 120);
    await addChat('A', '912222222222@c.us', 90 * DAY);
    await service.runScheduler(now);
    expect(sentTo()).toEqual(['911111111111@c.us']);
  });

  it('a deal that has just reached the stage is followed up even if its chat is old', async () => {
    await addRule({ createdAt: minutesAgo(DAY), conditions: { dealStage: DealStage.PROPOSAL } });
    for (const [chatId, stageAge] of [
      ['911111111111@c.us', 120],
      ['912222222222@c.us', 60 * DAY],
    ] as const) {
      const chat = await addChat('A', chatId, 60 * DAY);
      await ds.getRepository(Deal).save({
        businessId: 'A',
        title: 'd',
        contactName: 'Asha',
        contactPhone: '91',
        stage: DealStage.PROPOSAL,
        conversationId: chat.id,
        stageChangedAt: minutesAgo(stageAge),
      });
    }
    await service.runScheduler(now);
    expect(sentTo()).toEqual(['911111111111@c.us']);
  });
});
