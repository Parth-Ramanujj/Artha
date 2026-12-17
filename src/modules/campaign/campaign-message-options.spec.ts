import { DataSource } from 'typeorm';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Conversation } from '../conversation/entities/conversation.entity';
import { CampaignService } from './campaign.service';
import { CreateScheduledMessageDto } from './dto/campaign.dto';
import { Campaign } from './entities/campaign.entity';
import { CampaignRecipient } from './entities/campaign-recipient.entity';
import { ContactConsent } from './entities/contact-consent.entity';
import { ScheduledMessage } from './entities/scheduled-message.entity';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

describe('messageOptions of a scheduled message', () => {
  let ds: DataSource;

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Campaign, CampaignRecipient, ScheduledMessage, ContactConsent, Conversation],
      synchronize: true,
    }).initialize();
  });

  afterEach(() => ds.destroy());

  it('is still accepted, but comes back as null because only the text is sent', async () => {
    const dto = plainToInstance(CreateScheduledMessageDto, {
      sessionId: 'sess',
      chatId: '919999999991@c.us',
      content: 'Hello',
      messageOptions: { metaTemplate: { name: 'offer', language: 'en' } },
      scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).toEqual([]);

    const repo = ds.getRepository(ScheduledMessage);
    const service = new CampaignService(
      repo,
      ds.getRepository(Campaign),
      ds.getRepository(CampaignRecipient),
      ds.getRepository(ContactConsent),
      {} as never,
      {} as never,
      {} as never,
      ds.getRepository(Conversation),
    );
    const saved = await service.createScheduledMessage('biz', dto);
    expect(saved).toMatchObject({ content: 'Hello', messageOptions: null });
    expect(await repo.findOneByOrFail({ id: saved.id })).toMatchObject({ content: 'Hello', messageOptions: null });
  });
});
