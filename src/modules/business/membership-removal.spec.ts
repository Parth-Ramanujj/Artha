import { DataSource } from 'typeorm';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { Session } from '../session/entities/session.entity';
import { BusinessService } from './business.service';
import { Business } from './entities/business.entity';
import { BusinessMembership } from './entities/business-membership.entity';

// SEC-02: a removed member must lose access, never be widened to "no business" (= the owner's level).
describe('Removing a member of a business', () => {
  let ds: DataSource;
  let businesses: BusinessService;
  const evicted: string[] = [];

  beforeEach(async () => {
    evicted.length = 0;
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Business, BusinessMembership, ApiKey, Session],
      synchronize: true,
    });
    await ds.initialize();
    const gateway = { evictApiKey: (id: string) => evicted.push(id) };
    businesses = new BusinessService(
      ds.getRepository(Business),
      ds.getRepository(BusinessMembership),
      ds.getRepository(ApiKey),
      ds.getRepository(Session),
      { get: () => gateway } as never,
    );
  });
  afterEach(() => ds.destroy());

  const makeKey = (businessId: string | null) =>
    ds.getRepository(ApiKey).save({
      name: 'member',
      keyHash: 'h'.repeat(64),
      keyPrefix: 'owa_k1_abcd',
      role: ApiKeyRole.OPERATOR,
      businessId,
      allowedFeatures: businessId ? ['conversations'] : null,
      isActive: true,
    } as Partial<ApiKey>);

  it.each([
    ['a customer key made for the business', true],
    ['a key that joined without a business', false],
  ])('switches off %s and keeps it tied to that business', async (_label, ownKey) => {
    const a = await businesses.create({ name: 'A' });
    const key = await makeKey(ownKey ? a.id : null);
    const membership = await businesses.addMembership(a.id, { apiKeyId: key.id });

    await businesses.removeMembership(a.id, membership.id);

    const after = await ds.getRepository(ApiKey).findOneByOrFail({ id: key.id });
    expect(after.businessId).toBe(a.id);
    expect(after.isActive).toBe(false);
    expect(evicted).toEqual([key.id]);
  });

  it('leaves a key of another business alone', async () => {
    const a = await businesses.create({ name: 'A' });
    const b = await businesses.create({ name: 'B' });
    const key = await makeKey(b.id);
    const membership = await ds.getRepository(BusinessMembership).save({ businessId: a.id, apiKeyId: key.id });

    await businesses.removeMembership(a.id, membership.id);

    const after = await ds.getRepository(ApiKey).findOneByOrFail({ id: key.id });
    expect(after).toMatchObject({ businessId: b.id, isActive: true });
    expect(evicted).toEqual([]);
  });
});
