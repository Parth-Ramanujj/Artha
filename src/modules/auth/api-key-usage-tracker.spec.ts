import { DataSource } from 'typeorm';
import { ApiKeyUsageTracker } from './api-key-usage-tracker.service';
import { ApiKey, ApiKeyRole } from './entities/api-key.entity';

// SEC-05: the usage write saved the whole key, so a key read before a revoke and saved after it
// came back active.
describe('ApiKeyUsageTracker', () => {
  let ds: DataSource;
  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [ApiKey], synchronize: true });
    await ds.initialize();
  });
  afterEach(() => ds.destroy());

  it('a revoke made while a request was in flight stays revoked', async () => {
    const repo = ds.getRepository(ApiKey);
    const { id } = await repo.save(
      repo.create({ name: 'k', keyHash: 'h1', keyPrefix: 'owa_k1_x', role: ApiKeyRole.OPERATOR, isActive: true }),
    );
    const inFlight = await repo.findOneByOrFail({ id }); // read by the auth check, still active
    await repo.update({ id }, { isActive: false }); // the owner revokes now

    await new ApiKeyUsageTracker(repo).record(inFlight);

    const after = await repo.findOneByOrFail({ id });
    expect(after.isActive).toBe(false);
    expect(after.usageCount).toBe(1);
    expect(after.lastUsedAt).toBeInstanceOf(Date);
  });
});
