import { DataSource, Repository } from 'typeorm';
import { DealService } from './deal.service';
import { Deal, DealStage } from './entities/deal.entity';
import { Contact } from './entities/contact.entity';
import { Conversation } from './entities/conversation.entity';

describe('DealService.getMetrics (SQLite)', () => {
  let ds: DataSource;
  let dealRepo: Repository<Deal>;
  let service: DealService;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Deal, Contact, Conversation],
      synchronize: true,
    });
    await ds.initialize();
    dealRepo = ds.getRepository(Deal);
    const businesses = { getOrCreateDefaultBusiness: jest.fn().mockResolvedValue({ id: 'def' }) };
    service = new DealService(dealRepo, ds.getRepository(Contact), ds.getRepository(Conversation), businesses as never);
  });
  afterEach(async () => {
    await ds.destroy();
  });

  const deal = (businessId: string, stage: DealStage, amount: number) =>
    dealRepo.save(dealRepo.create({ businessId, title: 't', contactName: 'c', contactPhone: '1', stage, amount }));

  it('totals value, counts and win rate per stage for one business only', async () => {
    await deal('biz', DealStage.LEAD, 100.5);
    await deal('biz', DealStage.LEAD, 200);
    await deal('biz', DealStage.WON, 1000);
    await deal('biz', DealStage.LOST, 50);
    await deal('biz', DealStage.LOST, 0);
    await deal('other', DealStage.WON, 9999);

    expect(await service.getMetrics('biz')).toEqual({
      totalValue: 1350.5,
      activeCount: 2,
      wonCount: 1,
      lostCount: 2,
      winRate: 33,
      byStage: {
        [DealStage.LEAD]: { count: 2, totalAmount: 300.5 },
        [DealStage.WON]: { count: 1, totalAmount: 1000 },
        [DealStage.LOST]: { count: 2, totalAmount: 50 },
      },
    });
  });

  it('counts the default business with legacy rows, and is all zero without deals', async () => {
    expect(await service.getMetrics('biz')).toEqual({
      totalValue: 0,
      activeCount: 0,
      wonCount: 0,
      lostCount: 0,
      winRate: 0,
      byStage: {},
    });
    await deal('def', DealStage.WON, 10);
    await deal('', DealStage.LEAD, 5);
    expect(await service.getMetrics('')).toMatchObject({ totalValue: 15, wonCount: 1, activeCount: 1 });
  });
});
