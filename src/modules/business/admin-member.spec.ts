import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { Session } from '../session/entities/session.entity';
import { BusinessService } from './business.service';
import { Business } from './entities/business.entity';
import { BusinessMembership } from './entities/business-membership.entity';

// SEC-06: a platform admin key added as a "viewer" member still exported every secret and minted
// admin keys, because no check reads the member role. Short-term fix: admin keys cannot be members.
describe('A platform admin key as a business member', () => {
  let ds: DataSource;
  let businesses: BusinessService;
  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Business, BusinessMembership, ApiKey, Session],
      synchronize: true,
    });
    await ds.initialize();
    businesses = new BusinessService(
      ds.getRepository(Business),
      ds.getRepository(BusinessMembership),
      ds.getRepository(ApiKey),
      ds.getRepository(Session),
    );
  });
  afterEach(() => ds.destroy());

  const key = (role: ApiKeyRole, n: string) =>
    ds
      .getRepository(ApiKey)
      .save({ name: n, keyHash: n.repeat(64).slice(0, 64), keyPrefix: 'owa_k1_' + n, role, isActive: true });

  it('is refused, and nothing is stored', async () => {
    const b = await ds.getRepository(Business).save({ name: 'Shop', slug: 'shop' });
    const admin = await key(ApiKeyRole.ADMIN, 'a');
    await expect(businesses.addMembership(b.id, { apiKeyId: admin.id })).rejects.toThrow(BadRequestException);
    expect(await ds.getRepository(BusinessMembership).count()).toBe(0);
    expect((await ds.getRepository(ApiKey).findOneByOrFail({ id: admin.id })).businessId).toBeNull();
  });

  it('an operator key can still be added', async () => {
    const b = await ds.getRepository(Business).save({ name: 'Shop', slug: 'shop' });
    const op = await key(ApiKeyRole.OPERATOR, 'o');
    await expect(businesses.addMembership(b.id, { apiKeyId: op.id })).resolves.toMatchObject({ apiKeyId: op.id });
  });
});
