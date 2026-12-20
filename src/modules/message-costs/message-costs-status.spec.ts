import { DataSource } from 'typeorm';
import { Campaign } from '../campaign/entities/campaign.entity';
import { CampaignRecipient, RecipientStatus } from '../campaign/entities/campaign-recipient.entity';
import { Notification } from '../conversation/entities/notification.entity';
import { Message } from '../message/entities/message.entity';
import { Session } from '../session/entities/session.entity';
import { MessageCharge } from './entities/message-charge.entity';
import { MessageCostSetting } from './entities/message-cost-setting.entity';
import { MessageCostsService } from './message-costs.service';

const PRICE = { billable: true, category: 'marketing', type: 'regular' };
const CHAT = '919999999991@c.us';

describe('WhatsApp status reports that arrive together', () => {
  let ds: DataSource;
  let service: MessageCostsService;
  let chargeMessage: jest.Mock;
  let sessionId: string;
  let campaignId: string;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      synchronize: true,
      entities: [MessageCharge, MessageCostSetting, Session, Message, Campaign, CampaignRecipient, Notification],
    });
    await ds.initialize();
    chargeMessage = jest.fn().mockResolvedValue(undefined);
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
      { chargeMessage, paysByWallet: () => Promise.resolve(false) } as never, // no wallet billing
    );
    sessionId = (await ds.getRepository(Session).save({ name: 's', businessId: 'biz', config: {} })).id;
    campaignId = (await ds.getRepository(Campaign).save({ businessId: 'biz', name: 'c', sessionId })).id;
    await ds.getRepository(CampaignRecipient).save({ campaignId, chatId: CHAT, status: RecipientStatus.SENT });
  });
  afterEach(() => ds.destroy());

  const send = () => service.recordSend({ sessionId, waMessageId: 'w', chatId: CHAT, campaignId, source: 'campaign' });
  const status = (s: string, info = {}) => service.recordStatus(sessionId, 'w', s, CHAT, info);
  const campaign = () => ds.getRepository(Campaign).findOneByOrFail({ id: campaignId });
  const charge = () => ds.getRepository(MessageCharge).findOneByOrFail({ waMessageId: 'w' });

  it.each([
    ['delivered, read', ['delivered', 'read']],
    ['read, delivered', ['read', 'delivered']],
    ['the same one twice', ['read', 'read', 'delivered', 'delivered']],
  ])('counts and charges one message once: %s', async (_name, order) => {
    await send();
    await status('sent', PRICE);
    await Promise.all(order.map(s => status(s, PRICE)));
    expect((await campaign()).deliveredCount).toBe(1);
    expect(await charge()).toMatchObject({ status: 'read', estimatedInr: 0.8631 });
    expect((await ds.getRepository(CampaignRecipient).findOneByOrFail({ campaignId })).status).toBe('read');
    expect(chargeMessage).toHaveBeenCalledTimes(1);
  });

  it('counts one failure once', async () => {
    await send();
    await Promise.all([1, 2].map(() => status('failed', { errorCode: 131026 })));
    expect((await campaign()).failedCount).toBe(1);
  });

  it('keeps the price and the campaign when the first report meets the send itself', async () => {
    await Promise.all([status('sent', PRICE), send()]);
    expect(await charge()).toMatchObject({
      campaignId,
      source: 'campaign',
      category: 'marketing',
      estimatedInr: 0.8631,
    });
  });

  it('counts a delivery that was reported before the send was written down', async () => {
    await status('delivered', PRICE);
    await send();
    await send();
    expect((await campaign()).deliveredCount).toBe(1);
  });

  it('counts a delivery once whichever of the two is first', async () => {
    await Promise.all([status('delivered', PRICE), send(), status('read', PRICE)]);
    expect((await campaign()).deliveredCount).toBe(1);
    expect(chargeMessage).toHaveBeenCalledTimes(1);
  });

  it('charges a delivered message whose price comes later, and never an old one again', async () => {
    await send();
    await status('delivered');
    expect(chargeMessage).not.toHaveBeenCalled();
    await status('delivered', PRICE);
    await status('read', PRICE);
    expect(chargeMessage).toHaveBeenCalledTimes(1);
  });

  it('sends one budget alert for several reports', async () => {
    await ds.getRepository(MessageCostSetting).save({ businessId: 'biz', monthlyBudgetInr: 1 });
    await Promise.all(['a', 'b', 'c'].map(id => service.recordStatus(sessionId, id, 'delivered', CHAT, PRICE)));
    expect(await ds.getRepository(Notification).countBy({ type: 'budget_alert' })).toBe(1);
  });
});
