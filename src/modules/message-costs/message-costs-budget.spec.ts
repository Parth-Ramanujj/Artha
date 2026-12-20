import { DataSource } from 'typeorm';
import { Campaign } from '../campaign/entities/campaign.entity';
import { CampaignRecipient } from '../campaign/entities/campaign-recipient.entity';
import { Notification } from '../conversation/entities/notification.entity';
import { Message } from '../message/entities/message.entity';
import { Session } from '../session/entities/session.entity';
import { MessageCharge } from './entities/message-charge.entity';
import { MessageCostSetting } from './entities/message-cost-setting.entity';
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
      entities: [MessageCharge, MessageCostSetting, Session, Message, Campaign, CampaignRecipient, Notification],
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
    await service.updateSettings('default', 2); // 80% is 1.60; a message is 0.78
    await deliver(owner, 2);
    expect(await alerts()).toHaveLength(0);
    await deliver(owner, 3);
    expect(await alerts()).toEqual([expect.objectContaining({ businessId: 'default' })]);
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
