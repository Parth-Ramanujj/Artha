import { DataSource } from 'typeorm';
import { AiAgentService } from '../ai/ai-agent.service';
import { AiAgent } from '../ai/entities/ai-agent.entity';
import { AiConfig } from '../ai/entities/ai-config.entity';
import { KnowledgeDocument } from '../ai/entities/knowledge-document.entity';
import { WorkforceCustomer } from '../ai-workforce/entities/workforce-customer.entity';
import { WorkforceUsage } from '../ai-workforce/entities/workforce-usage.entity';
import { WorkforceHire } from '../ai-workforce/entities/workforce-hire.entity';
import { Session } from '../session/entities/session.entity';
import { BusinessService } from './business.service';
import { Business } from './entities/business.entity';

describe('AI data of a business', () => {
  let ds: DataSource;
  let businesses: BusinessService;
  const updateKeys = jest.fn(() => Promise.resolve({ affected: 1 }));
  const savedKey = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
  const stored = async () =>
    (await ds.query<Array<{ t: string }>>('SELECT "externalAuthToken" AS t FROM ai_agents')).map(r => r.t);

  beforeEach(async () => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'test-encryption-key';
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        Business,
        AiConfig,
        AiAgent,
        KnowledgeDocument,
        Session,
        WorkforceCustomer,
        WorkforceHire,
        WorkforceUsage,
      ],
      synchronize: true,
    });
    await ds.initialize();
    businesses = new BusinessService(
      ds.getRepository(Business),
      {} as never,
      { update: updateKeys } as never,
      ds.getRepository(Session),
    );
  });
  afterEach(async () => {
    if (savedKey === undefined) delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
    else process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = savedKey;
    await ds.destroy();
  });

  it('goes when the business is deleted, and only for that business', async () => {
    for (const name of ['Gone', 'Stays']) {
      const { id: businessId } = await businesses.create({ name });
      await ds.getRepository(AiConfig).save({ businessId });
      await ds.getRepository(AiAgent).save({ businessId, name });
      await ds.getRepository(KnowledgeDocument).save({ businessId, title: name, fileType: 'faq', content: 'x' });
    }
    const gone = await ds.getRepository(Business).findOneByOrFail({ name: 'Gone' });
    const stays = await ds.getRepository(Business).findOneByOrFail({ name: 'Stays' });
    await businesses.remove(gone.id);
    for (const entity of [AiConfig, AiAgent, KnowledgeDocument]) {
      expect((await ds.getRepository(entity).find()).map(r => r.businessId)).toEqual([stays.id]);
    }
    expect(await ds.getRepository(Business).count()).toBe(1);
  });

  it('frees the place with the partner, stops its hires and closes its keys', async () => {
    const ids: string[] = [];
    for (const name of ['Gone', 'Stays']) {
      const { id } = await businesses.create({ name });
      ids.push(id);
      await ds.getRepository(WorkforceCustomer).save({ businessId: id, partnerId: 'p', name, externalId: name });
      await ds.getRepository(WorkforceUsage).save({ id: `use-${name}`, businessId: id, metric: 'posts' });
      await ds.getRepository(WorkforceHire).save({
        id: `hire-${name}`,
        partnerId: 'p',
        customerBusinessId: id,
        agentId: 'sales',
        keyPrefix: 'owa_x',
        days: 30,
        startsAt: new Date(),
        endsAt: new Date(Date.now() + 86_400_000),
        stoppedAt: null,
      });
    }
    await businesses.remove(ids[0]);
    expect((await ds.getRepository(WorkforceCustomer).find()).map(c => c.name)).toEqual(['Stays']);
    expect((await ds.getRepository(WorkforceUsage).find()).map(u => u.id)).toEqual(['use-Stays']);
    const hires = await ds.getRepository(WorkforceHire).find({ order: { id: 'ASC' } });
    expect(hires.map(h => [h.id, !!h.stoppedAt])).toEqual([
      ['hire-Gone', true],
      ['hire-Stays', false],
    ]);
    expect(updateKeys).toHaveBeenCalledWith({ businessId: ids[0] }, { isActive: false });
  });

  describe('the login of an external agent', () => {
    const create = (externalAuthHeader: string) =>
      new AiAgentService(
        ds.getRepository(AiAgent),
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ).create('b', {
        name: 'x',
        isExternal: true,
        externalWebhookUrl: 'https://example.com/hook',
        externalAuthHeader,
      });

    it('is stored encrypted, fits its column and is read back', async () => {
      const login = `Bearer ${'k'.repeat(323)}`;
      const { id } = await create(login);
      expect((await stored())[0]).not.toContain('k'.repeat(20));
      expect((await stored())[0].length).toBeLessThanOrEqual(500);
      expect((await ds.getRepository(AiAgent).findOneByOrFail({ id })).externalAuthToken).toBe(login);
    });

    it('saved before as plain text still works, and is encrypted on the next save', async () => {
      const { id } = await create('Bearer old');
      await ds.query(`UPDATE ai_agents SET "externalAuthToken" = 'Bearer old'`);
      const agent = await ds.getRepository(AiAgent).findOneByOrFail({ id });
      expect(agent.externalAuthToken).toBe('Bearer old');
      await ds.getRepository(AiAgent).save({ ...agent, name: 'renamed' });
      expect((await stored())[0]).toMatch(/^v1\./);
      expect((await ds.getRepository(AiAgent).findOneByOrFail({ id })).externalAuthToken).toBe('Bearer old');
    });
  });
});
