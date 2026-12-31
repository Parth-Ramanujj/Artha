import { DataSource } from 'typeorm';
import { Campaign } from '../campaign/entities/campaign.entity';
import { CampaignRecipient } from '../campaign/entities/campaign-recipient.entity';
import { Notification } from '../conversation/entities/notification.entity';
import { Message, MessageDirection } from '../message/entities/message.entity';
import { Session } from '../session/entities/session.entity';
import { MessageCharge } from './entities/message-charge.entity';
import { MessageCostSetting } from './entities/message-cost-setting.entity';
import { MessageCostsService } from './message-costs.service';

const HOUR = 60 * 60 * 1000;
const PERSON = '919999999991@c.us';

describe('campaign replies and the pre-check', () => {
  let ds: DataSource;
  let service: MessageCostsService;
  let own: string;
  let other: string;
  const start = new Date(Date.now() - 10 * 24 * HOUR);
  const at = (hours: number) => new Date(start.getTime() + hours * HOUR);
  const scope = { businessId: 'biz', defaultBusinessId: 'default' };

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
    own = (await ds.getRepository(Session).save({ name: 'own', businessId: 'biz', config: {} })).id;
    other = (await ds.getRepository(Session).save({ name: 'other', businessId: 'biz', config: {} })).id;
  });
  afterEach(() => ds.destroy());

  let n = 0;
  const campaign = async (name: string, startedAt: Date, completedAt: Date) => {
    const c = await ds
      .getRepository(Campaign)
      .save({ businessId: 'biz', name, sessionId: own, startedAt, completedAt });
    await ds.getRepository(MessageCharge).save({
      businessId: 'biz',
      sessionId: own,
      waMessageId: `w${n++}`,
      chatId: PERSON,
      campaignId: c.id,
      status: 'delivered',
      createdAt: startedAt,
    });
    return c.id;
  };
  const reply = (sessionId: string, createdAt: Date, chatId = PERSON) =>
    ds.getRepository(Message).save({
      sessionId,
      waMessageId: `in${n++}`,
      chatId,
      from: chatId,
      to: 'me',
      body: 'hi',
      direction: MessageDirection.INCOMING,
      createdAt,
    });
  const replies = async () =>
    Object.fromEntries((await service.summary(scope, 30)).campaigns.map(c => [c.name, c.replies]));

  it('counts a reply once, for the latest campaign that reached the person', async () => {
    await campaign('first', at(0), at(1));
    await campaign('second', at(5), at(6));
    await reply(own, at(7));
    expect(await replies()).toEqual({ first: 0, second: 1 });
  });

  it('leaves out a reply on another number and one long after the campaign', async () => {
    await campaign('only', at(0), at(1));
    await reply(other, at(2));
    await reply(own, at(1 + 4 * 24));
    expect(await replies()).toEqual({ only: 0 });
    await reply(own, at(2));
    expect(await replies()).toEqual({ only: 1 });
  });

  it('checks every number of a 10,000-person list, not only the first 5,000', async () => {
    const late = '919999990000@c.us';
    await reply(own, new Date(Date.now() - HOUR), late);
    const list = Array.from({ length: 9_999 }, (_, i) => `9180000${String(i).padStart(5, '0')}@c.us`).concat(late);
    expect(await service.precheck(scope, list)).toEqual({ inWindow: 1, failedBefore: 0 });
  });
});
