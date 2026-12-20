import { DataSource } from 'typeorm';
import { OWN_BUSINESS_KEY, UNSCOPED_KEY } from '../auth/decorators/auth.decorators';
import { ApiKey } from '../auth/entities/api-key.entity';
import { Campaign } from '../campaign/entities/campaign.entity';
import { CampaignRecipient } from '../campaign/entities/campaign-recipient.entity';
import { Notification } from '../conversation/entities/notification.entity';
import { Message } from '../message/entities/message.entity';
import { Session } from '../session/entities/session.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { MessageCharge } from './entities/message-charge.entity';
import { MessageCostSetting } from './entities/message-cost-setting.entity';
import { MessageCostsController } from './message-costs.controller';
import { MessageCostsService } from './message-costs.service';

const PRICE = { billable: true, category: 'marketing', type: 'regular' };

describe('the monthly budget alert', () => {
  let ds: DataSource;
  let service: MessageCostsService;
  let owner: string;
  let customer: string;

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
    service = new MessageCostsService(
      ds.getRepository(MessageCharge),
      ds.getRepository(MessageCostSetting),
      ds.getRepository(Session),
      ds.getRepository(Message),
      ds.getRepository(Campaign),
      ds.getRepository(CampaignRecipient),
      ds.getRepository(Notification),
      { getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'default' }) } as never,
    );
    const sessions = ds.getRepository(Session);
    // A number the owner made has no business; everywhere else it counts as the default business's.
    owner = (await sessions.save({ name: 'owner', businessId: null, config: {} })).id;
    customer = (await sessions.save({ name: 'customer', businessId: 'biz', config: {} })).id;
  });
  afterEach(() => ds.destroy());

  let n = 0;
  const deliver = async (sessionId: string, count: number) => {
    for (let i = 0; i < count; i++)
      await service.recordStatus(sessionId, `w${n++}`, 'delivered', '919999999991@c.us', PRICE);
  };
  const alerts = () => ds.getRepository(Notification).find({ where: { type: 'budget_alert' } });

  it("reaches the owner for the owner's numbers, once, at 80%", async () => {
    await service.updateSettings('default', 2); // 80% is 1.60; a message is 0.8631
    await deliver(owner, 1);
    expect(await alerts()).toHaveLength(0);
    await deliver(owner, 2);
    expect(await alerts()).toEqual([expect.objectContaining({ businessId: 'default' })]);
  });

  it('shows a business that pays through the wallet what the wallet charged, and alerts on that', async () => {
    // The customer's wallet charges ₹1.50 a message instead of Meta's ₹0.86.
    const wallet = {
      chargeMessage: (sessionId: string, wamid: string) =>
        ds.getRepository(WalletTransaction).insert({
          businessId: 'biz',
          type: 'charge',
          amountPaise: -150,
          description: 'm',
          reference: `msg:${sessionId}:${wamid}`,
        }),
      paysByWallet: (businessId: string) => Promise.resolve(businessId === 'biz'),
    };
    service = new MessageCostsService(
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
    await service.updateSettings('biz', 3); // 80% is 2.40: two wallet charges, but four Meta prices
    await deliver(customer, 1);
    expect(await alerts()).toHaveLength(0);
    await deliver(customer, 1);
    expect(await alerts()).toEqual([expect.objectContaining({ businessId: 'biz' })]);
    const mine = await service.summary({ businessId: 'biz', defaultBusinessId: 'default' }, 30);
    expect(mine).toMatchObject({ pricing: 'wallet', totals: { inr: 3 }, budget: { monthSpendInr: 3 } });
    await deliver(owner, 1);
    const owners = await service.summary({ businessId: 'default', defaultBusinessId: 'default' }, 30);
    expect(owners).toMatchObject({ pricing: 'estimate', totals: { inr: 0.86 } });
  });

  it('is closed to a deactivated business, like the other analytics pages', () => {
    expect(Reflect.getMetadata('requireActiveBusiness', MessageCostsController)).toBe(true);
  });

  it('may be set by a customer, for its own business only', async () => {
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const route = MessageCostsController.prototype.updateSettings;
    expect(Reflect.getMetadata(OWN_BUSINESS_KEY, route)).toBe(true);
    expect(Reflect.getMetadata(UNSCOPED_KEY, route)).toBe(true); // not by a key limited to some numbers
    const businesses = { getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'default' }) };
    const controller = new MessageCostsController(service, businesses as never);
    await service.updateSettings('default', 500);
    await controller.updateSettings({ businessId: 'biz' } as ApiKey, { monthlyBudgetInr: 2 });
    expect(await service.getSettings('biz')).toEqual({ monthlyBudgetInr: 2 });
    expect(await service.getSettings('default')).toEqual({ monthlyBudgetInr: 500 });
    await deliver(customer, 3);
    expect(await alerts()).toEqual([expect.objectContaining({ businessId: 'biz' })]);
  });

  it("does not count the owner's spending towards a customer's budget", async () => {
    await service.updateSettings('biz', 2);
    await deliver(owner, 5);
    await deliver(customer, 1);
    expect(await alerts()).toHaveLength(0);
    await deliver(customer, 2);
    expect(await alerts()).toEqual([expect.objectContaining({ businessId: 'biz' })]);
  });
});
