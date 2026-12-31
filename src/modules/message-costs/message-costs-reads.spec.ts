import { ForbiddenException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ApiKey } from '../auth/entities/api-key.entity';
import { Campaign } from '../campaign/entities/campaign.entity';
import { CampaignRecipient } from '../campaign/entities/campaign-recipient.entity';
import { Notification } from '../conversation/entities/notification.entity';
import { Message, MessageDirection } from '../message/entities/message.entity';
import { Session } from '../session/entities/session.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { MessageCharge } from './entities/message-charge.entity';
import { MessageCostSetting } from './entities/message-cost-setting.entity';
import { MessageCostsController } from './message-costs.controller';
import { MessageCostsService } from './message-costs.service';

const HOUR = 60 * 60 * 1000;
const PERSON = '919999999991@c.us';

/** The read routes of Message Costs other than the summary: tips, Meta's bill and one message's delivery. */
describe('Message Costs reads', () => {
  let ds: DataSource;
  let mine: string;
  let theirs: string;
  const scope = { businessId: 'biz', defaultBusinessId: 'default' };
  const engines = new Map<string, object>();
  const service = () =>
    new MessageCostsService(
      ds.getRepository(MessageCharge),
      ds.getRepository(MessageCostSetting),
      ds.getRepository(Session),
      ds.getRepository(Message),
      ds.getRepository(Campaign),
      ds.getRepository(CampaignRecipient),
      ds.getRepository(Notification),
      { getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'default' }) } as never,
      { get: (id: string) => engines.get(id) } as never,
    );

  beforeEach(async () => {
    engines.clear();
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      synchronize: true,
      entities: [
        MessageCharge,
        MessageCostSetting,
        Session,
        Message,
        Campaign,
        CampaignRecipient,
        Notification,
        WalletTransaction,
      ],
    });
    await ds.initialize();
    mine = (await ds.getRepository(Session).save({ name: 'mine', businessId: 'biz', config: {} })).id;
    theirs = (await ds.getRepository(Session).save({ name: 'theirs', businessId: 'other', config: {} })).id;
  });
  afterEach(() => ds.destroy());

  let n = 0;
  const charge = (sessionId: string, row: Partial<MessageCharge> = {}) =>
    ds.getRepository(MessageCharge).save({
      sessionId,
      businessId: sessionId === mine ? 'biz' : 'other',
      waMessageId: `w${n++}`,
      chatId: PERSON,
      category: 'marketing',
      billable: true,
      status: 'delivered',
      estimatedInr: 0.86,
      ...row,
    });

  describe('saving tips', () => {
    it('finds a paid template sent to someone who had just written, on its own numbers only', async () => {
      await ds.getRepository(Message).save({
        sessionId: mine,
        waMessageId: 'in1',
        chatId: PERSON,
        from: PERSON,
        to: 'me',
        body: 'hi',
        direction: MessageDirection.INCOMING,
        createdAt: new Date(Date.now() - 2 * HOUR),
      });
      await charge(mine, { createdAt: new Date(Date.now() - HOUR) });
      for (let i = 0; i < 5; i++) await charge(theirs, { createdAt: new Date(Date.now() - HOUR) });
      const tips = await service().suggestions(scope, 30);
      expect(tips.find(t => t.id === 'paid_in_window')).toMatchObject({ count: 1, savingInr: 0.86 });
      // The other business's five messages to the same person count nowhere here.
      expect(tips.find(t => t.id === 'too_frequent')).toBeUndefined();
    });

    it('finds the same with more than 500 people, where it reads the period in one go', async () => {
      const written = '919000000600@c.us';
      for (let i = 0; i <= 600; i++)
        await charge(mine, {
          chatId: `9190000${String(i).padStart(5, '0')}@c.us`,
          createdAt: new Date(Date.now() - HOUR),
        });
      for (const sessionId of [mine, theirs])
        await ds.getRepository(Message).save({
          sessionId,
          waMessageId: `in-${sessionId}`,
          chatId: sessionId === mine ? written : '919000000001@c.us',
          from: 'x',
          to: 'me',
          body: 'hi',
          direction: MessageDirection.INCOMING,
          createdAt: new Date(Date.now() - 2 * HOUR),
        });
      // Only the person who wrote to this business's number; the message to the other business does not count.
      expect((await service().suggestions(scope, 30)).find(t => t.id === 'paid_in_window')).toMatchObject({ count: 1 });
    });

    it('gives none to a business without numbers', async () => {
      expect(await service().suggestions({ businessId: 'empty', defaultBusinessId: 'default' }, 30)).toEqual([]);
    });
  });

  describe("Meta's bill", () => {
    it('refuses a number of another business', async () => {
      expect(await service().metaBill(scope, theirs, 30)).toEqual({
        available: false,
        reason: 'That WhatsApp number is not available to you.',
      });
    });

    it('says when the number is not a connected Cloud API number', async () => {
      expect(await service().metaBill(scope, mine, 30)).toMatchObject({
        available: false,
        reason: 'Only connected Cloud API numbers have a Meta bill.',
      });
    });

    it("adds up Meta's rows for the period", async () => {
      const getPricingAnalytics = jest.fn().mockResolvedValue([
        { category: 'MARKETING', type: 'REGULAR', volume: 10, cost: 8.6 },
        { category: 'UTILITY', type: 'REGULAR', volume: 4, cost: 0.461 },
      ]);
      engines.set(mine, { getPricingAnalytics });
      expect(await service().metaBill(scope, mine, 7)).toMatchObject({
        available: true,
        totalCost: 9.06,
        totalVolume: 14,
      });
      const [from, to] = getPricingAnalytics.mock.calls[0] as [number, number];
      expect(to - from).toBe(7 * 86_400);
    });

    it("passes on Meta's error instead of failing", async () => {
      engines.set(mine, { getPricingAnalytics: jest.fn().mockRejectedValue(new Error('token expired')) });
      expect(await service().metaBill(scope, mine, 30)).toEqual({
        available: false,
        reason: 'Meta did not return the bill: token expired',
      });
    });
  });

  describe("one message's delivery", () => {
    it('explains a failed message, and tells nothing about another business', async () => {
      await charge(mine, { waMessageId: 'bad', status: 'failed', errorCode: 131026, estimatedInr: 0 });
      await charge(theirs, { waMessageId: 'secret' });
      const failed = await service().deliveryStatus(scope, mine, 'bad');
      expect(failed).toMatchObject({ status: 'failed', errorCode: 131026, webhookSeen: true });
      expect(failed).toHaveProperty('why');
      expect(await service().deliveryStatus(scope, theirs, 'secret')).toEqual({ status: 'unknown' });
      expect(await service().deliveryStatus(scope, mine, 'never-sent')).toEqual({ status: 'unknown' });
    });
  });

  describe('the controller', () => {
    const costs = { metaBill: jest.fn(), deliveryStatus: jest.fn(), summary: jest.fn() };
    const controller = new MessageCostsController(
      costs as never,
      { getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'default' }) } as never,
    );
    const limited = { businessId: 'biz', allowedSessions: ['n1'], numberLimit: ['n1'] } as unknown as ApiKey;

    it('refuses a key limited to other numbers before asking Meta or the database', async () => {
      await expect(controller.metaBill(limited, { sessionId: 'n2' })).rejects.toThrow(ForbiddenException);
      await expect(controller.delivery(limited, { sessionId: 'n2', messageId: 'w' })).rejects.toThrow(
        ForbiddenException,
      );
      expect(costs.metaBill).not.toHaveBeenCalled();
      expect(costs.deliveryStatus).not.toHaveBeenCalled();
    });

    it('scopes a customer key to its business and the numbers it was made with', async () => {
      // A customer key's allowedSessions is its business's current numbers; numberLimit is what it was made with.
      const customer = { businessId: 'biz', allowedSessions: ['n1', 'n2'], numberLimit: null } as unknown as ApiKey;
      await controller.summary(customer, {});
      expect(costs.summary).toHaveBeenCalledWith(
        { businessId: 'biz', defaultBusinessId: 'default', allowedSessions: null },
        30,
      );
    });
  });
});
