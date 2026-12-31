/* istanbul ignore file -- PG-gated: only runs under DATABASE_TYPE=postgres (test-postgres CI job). */
import { DataSource } from 'typeorm';
import { FollowupService } from './followup.service';
import { FollowupRule, FollowupTrigger } from './entities/followup-rule.entity';
import { FollowupAttempt } from './entities/followup-attempt.entity';
import { Conversation, ConversationStatus } from './entities/conversation.entity';

// Runs against the tables scripts/pg-uuid-smoke.js migrated: there conversations.tags is jsonb, not text.
(process.env.DATABASE_TYPE === 'postgres' ? describe : describe.skip)('FollowupService (postgres)', () => {
  it('nudges open chats and skips the one that opted out', async () => {
    const ds = new DataSource({
      type: 'postgres',
      host: process.env.DATABASE_HOST || 'localhost',
      port: Number(process.env.DATABASE_PORT || 5432),
      username: process.env.DATABASE_USERNAME || 'artha',
      password: process.env.DATABASE_PASSWORD || 'artha',
      database: process.env.DATABASE_NAME || 'artha',
      entities: [FollowupRule, FollowupAttempt, Conversation],
    });
    await ds.initialize();
    try {
      const now = new Date();
      const businessId = `followup-pg-${now.getTime()}`;
      await ds.getRepository(FollowupRule).save({
        businessId,
        name: 'followup-pg',
        trigger: FollowupTrigger.CONVERSATION_IDLE,
        message: 'Still there?',
        delayMinutes: 60,
        maxAttempts: 1,
        cooldownMinutes: 1440,
        createdAt: new Date('2026-01-01'),
      });
      for (const [chatId, tags] of [
        ['911111111111@c.us', null],
        ['912222222222@c.us', ['dnd']],
        ['913333333333@c.us', ['vip']],
      ] as const) {
        await ds.getRepository(Conversation).save({
          businessId,
          sessionId: businessId,
          chatId,
          status: ConversationStatus.OPEN,
          lastMessageAt: new Date(now.getTime() - 90 * 60_000),
          tags: tags as string[] | null,
        } as Conversation);
      }
      const sendTextMessage = jest.fn().mockResolvedValue({ id: 'm' });
      const service = new FollowupService(
        ds.getRepository(FollowupRule),
        ds.getRepository(FollowupAttempt),
        ds.getRepository(Conversation),
        { get: () => ({ sendTextMessage }) } as never,
      );
      await expect(service.runScheduler(now)).resolves.toBe(2);
      const sentTo = (sendTextMessage.mock.calls as unknown[][]).map(c => c[0]).sort();
      expect(sentTo).toEqual(['911111111111@c.us', '913333333333@c.us']);
    } finally {
      await ds.getRepository(FollowupRule).delete({ name: 'followup-pg' });
      await ds.destroy();
    }
  });
});
