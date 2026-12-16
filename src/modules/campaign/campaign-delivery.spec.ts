import { DataSource } from 'typeorm';
import { Conversation } from '../conversation/entities/conversation.entity';
import { CampaignService } from './campaign.service';
import { Campaign, CampaignStatus } from './entities/campaign.entity';
import { CampaignRecipient } from './entities/campaign-recipient.entity';
import { ContactConsent } from './entities/contact-consent.entity';
import { ScheduledMessage } from './entities/scheduled-message.entity';

const PEOPLE = ['919999999991', '919999999992', '919999999993'];

describe('campaign delivery', () => {
  let ds: DataSource;
  let service: CampaignService;
  let sends: string[];
  const live = new Map([['sess', {}]]);

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Campaign, CampaignRecipient, ScheduledMessage, ContactConsent, Conversation],
      synchronize: true,
    });
    await ds.initialize();
    sends = [];
    const engine = {
      sendTextMessage: (_to: string, text: string) => {
        sends.push(text);
        return Promise.resolve({ id: 'm' });
      },
    };
    service = new CampaignService(
      ds.getRepository(ScheduledMessage),
      ds.getRepository(Campaign),
      ds.getRepository(CampaignRecipient),
      ds.getRepository(ContactConsent),
      { findOne: () => Promise.resolve({ id: 't1', sessionId: 'sess', body: 'Get 10% off' }) } as never,
      { mayUseSession: () => Promise.resolve(true) } as never,
      { get: (id: string) => (live.has(id) ? engine : undefined), keys: () => live.keys() } as never,
      ds.getRepository(Conversation),
    );
  });

  afterEach(() => ds.destroy());

  const statusOf = async (id: string) => (await service.findOneCampaign(id, 'biz')).status;

  async function campaign(over: object = {}) {
    const c = await service.createCampaign('biz', {
      name: 'c',
      sessionId: 'sess',
      messageContent: 'hi',
      ratePerMinute: 60,
      ...over,
    });
    await service.addRecipients(c.id, 'biz', { chatIds: PEOPLE });
    return c.id;
  }

  async function finished(id: string) {
    for (let i = 0; i < 100 && (await statusOf(id)) !== CampaignStatus.COMPLETED; i++) {
      await new Promise(r => setTimeout(r, 100));
    }
    expect(await statusOf(id)).toBe(CampaignStatus.COMPLETED);
  }

  it('refuses a second start, so nobody is messaged twice', async () => {
    const id = await campaign();
    const starts = await Promise.allSettled([service.startCampaign(id, 'biz'), service.startCampaign(id, 'biz')]);
    expect(starts.filter(s => s.status === 'fulfilled')).toHaveLength(1);
    await finished(id);
    expect(sends).toHaveLength(3);
    expect((await service.findOneCampaign(id, 'biz')).sentCount).toBe(3);
  }, 20_000);

  it('sends once per person when paused and started again before the next send', async () => {
    const id = await campaign();
    await service.startCampaign(id, 'biz');
    await new Promise(r => setTimeout(r, 200));
    await service.pauseCampaign(id, 'biz');
    await service.startCampaign(id, 'biz');
    await finished(id);
    expect(sends).toHaveLength(3);
  }, 20_000);
});
