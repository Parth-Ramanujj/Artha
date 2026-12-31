import { DataSource } from 'typeorm';
import { Campaign } from '../campaign/entities/campaign.entity';
import { CampaignRecipient } from '../campaign/entities/campaign-recipient.entity';
import { Notification } from '../conversation/entities/notification.entity';
import { Message } from '../message/entities/message.entity';
import { Session } from '../session/entities/session.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { MessageCharge } from './entities/message-charge.entity';
import { MessageCostSetting } from './entities/message-cost-setting.entity';
import { MessageCostsService } from './message-costs.service';

const DAY = 24 * 60 * 60 * 1000;

/** The totals of the Message Costs page, counted in the database instead of row by row. */
describe('the Message Costs summary', () => {
  let ds: DataSource;
  let number: string;
  let campaignId: string;
  const scope = { businessId: 'biz', defaultBusinessId: 'default' };
  // Noon UTC of today's India date: 17:30 in India, so each message falls on that India day.
  const today = new Date(new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10) + 'T12:00:00Z');
  const daysAgo = (d: number) => new Date(today.getTime() - d * DAY);
  const day = (d: number) => daysAgo(d).toISOString().slice(0, 10);

  const service = (wallet?: object) =>
    new MessageCostsService(
      ds.getRepository(MessageCharge),
      ds.getRepository(MessageCostSetting),
      ds.getRepository(Session),
      ds.getRepository(Message),
      ds.getRepository(Campaign),
      ds.getRepository(CampaignRecipient),
      ds.getRepository(Notification),
      { getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'default' }) } as never,
      undefined,
      wallet as never,
    );

  beforeEach(async () => {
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
    number = (await ds.getRepository(Session).save({ name: 'n', businessId: 'biz', config: {} })).id;
    const other = (await ds.getRepository(Session).save({ name: 'o', businessId: 'other', config: {} })).id;
    campaignId = (await ds.getRepository(Campaign).save({ businessId: 'biz', name: 'Diwali', sessionId: number })).id;
    const charges = ds.getRepository(MessageCharge);
    let n = 0;
    const add = (row: Partial<MessageCharge>) =>
      charges.save({ businessId: 'biz', sessionId: number, waMessageId: `w${n++}`, chatId: `91${n}@c.us`, ...row });
    await add({
      category: 'marketing',
      billable: true,
      status: 'read',
      estimatedInr: 0.86,
      campaignId,
      createdAt: daysAgo(0),
    });
    await add({
      category: 'marketing',
      billable: true,
      status: 'delivered',
      estimatedInr: 0.86,
      campaignId,
      createdAt: daysAgo(1),
    });
    await add({
      category: 'marketing',
      billable: true,
      status: 'failed',
      estimatedInr: 0,
      campaignId,
      createdAt: daysAgo(1),
    });
    await add({ category: 'utility', billable: true, status: 'delivered', estimatedInr: 0.115, createdAt: daysAgo(1) });
    await add({ category: 'service', billable: false, status: 'delivered', estimatedInr: 0, createdAt: daysAgo(2) });
    await add({ category: null, billable: null, status: 'sent', estimatedInr: 0, createdAt: daysAgo(2) });
    await add({ category: 'marketing', billable: true, status: 'read', estimatedInr: 0.86, createdAt: daysAgo(40) }); // outside 30 days
    await charges.save({
      businessId: 'other',
      sessionId: other,
      waMessageId: 'x',
      category: 'marketing',
      billable: true,
      status: 'read',
      estimatedInr: 9,
    }); // another business
  });
  afterEach(() => ds.destroy());

  it("adds up Meta's estimate by type, day and campaign", async () => {
    const s = await service().summary(scope, 30);
    expect(s).toMatchObject({
      pricing: 'estimate',
      totals: { messages: 6, inr: 1.84, free: 1, paid: 3 },
      campaigns: [{ id: campaignId, name: 'Diwali', messages: 3, delivered: 2, failed: 1, inr: 1.72 }],
    });
    expect(s.byCategory).toEqual(
      expect.arrayContaining([
        { category: 'marketing', messages: 3, paid: 2, free: 0, inr: 1.72 },
        { category: 'utility', messages: 1, paid: 1, free: 0, inr: 0.12 },
        { category: 'service', messages: 1, paid: 0, free: 1, inr: 0 },
        { category: 'unknown', messages: 1, paid: 0, free: 0, inr: 0 },
      ]),
    );
    expect(s.byCategory).toHaveLength(4);
    // Every day of the period, so the chart shows the gaps; the last three hold the messages.
    expect(s.byDay).toHaveLength(31);
    expect(s.byDay.slice(-4)).toEqual([
      { date: day(3), messages: 0, inr: 0 },
      { date: day(2), messages: 2, inr: 0 },
      { date: day(1), messages: 3, inr: 0.98 },
      { date: day(0), messages: 1, inr: 0.86 },
    ]);
  });

  it('keeps the spending of a deleted number, but not who its messages went to', async () => {
    const before = await service().summary(scope, 30);
    await ds.getRepository(Session).delete(number);
    await ds.getRepository(MessageCharge).update({ sessionId: number }, { chatId: null }); // as SessionService.delete
    const after = await service().summary(scope, 30);
    expect(after.totals).toEqual(before.totals);
    expect(after.budget.monthSpendInr).toBe(before.budget.monthSpendInr);
    // A key limited to that number when it was made still sees its history.
    expect((await service().summary({ ...scope, allowedSessions: [number] }, 30)).totals).toEqual(before.totals);
    expect((await service().summary({ ...scope, allowedSessions: ['another'] }, 30)).totals.messages).toBe(0);
  });

  it('puts a message on its India-time day', async () => {
    // 20:00 UTC yesterday is 01:30 today in India.
    const late = new Date(`${day(1)}T20:00:00Z`);
    await ds.getRepository(MessageCharge).save({
      businessId: 'biz',
      sessionId: number,
      waMessageId: 'late',
      status: 'sent',
      estimatedInr: 0,
      createdAt: late,
    });
    const byDay = (await service().summary(scope, 30)).byDay;
    expect(byDay.find(d => d.date === day(0))).toMatchObject({ messages: 2 });
    expect(byDay.find(d => d.date === day(1))).toMatchObject({ messages: 3 });
  });

  it('uses what the wallet charged when the business pays through the wallet', async () => {
    const txs = ds.getRepository(WalletTransaction);
    const charge = (wamid: string, paise: number) =>
      txs.save({
        businessId: 'biz',
        type: 'charge',
        amountPaise: -paise,
        description: 'm',
        reference: `msg:${number}:${wamid}`,
      });
    await charge('w0', 150);
    await charge('w3', 25);
    const wallet = {
      paysByWallet: (b: string) => Promise.resolve(b === 'biz'),
    };
    const s = await service(wallet).summary(scope, 30);
    expect(s).toMatchObject({ pricing: 'wallet', totals: { messages: 6, inr: 1.75, paid: 2 } });
    expect(s.campaigns[0]).toMatchObject({ inr: 1.5 });
  });
});
