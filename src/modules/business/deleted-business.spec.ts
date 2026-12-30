import { ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AiAgent } from '../ai/entities/ai-agent.entity';
import { AiConfig } from '../ai/entities/ai-config.entity';
import { KnowledgeDocument } from '../ai/entities/knowledge-document.entity';
import { WorkforceCustomer } from '../ai-workforce/entities/workforce-customer.entity';
import { WorkforceHire } from '../ai-workforce/entities/workforce-hire.entity';
import { WorkforceUsage } from '../ai-workforce/entities/workforce-usage.entity';
import { StorageService } from '../../common/storage/storage.service';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { UserAccount } from '../auth/entities/user-account.entity';
import { Integration } from '../integrations/entities/integration.entity';
import { SyncConfig } from '../integrations/entities/sync-config.entity';
import { ShopifyCheckout, ShopifyStore } from '../commerce/entities/shopify.entity';
import { Session } from '../session/entities/session.entity';
import { SessionService } from '../session/session.service';
import { BusinessService } from './business.service';
import { Business } from './entities/business.entity';
import { BusinessMembership } from './entities/business-membership.entity';

// FUNC-02, first step: background jobs leave out businesses in suspendedIds(). A deleted business was not
// in it (its row is gone), so its running campaign and other jobs kept going for its leftover numbers.
describe('A deleted business', () => {
  let ds: DataSource;
  let businesses: BusinessService;
  const evicted: string[] = [];

  beforeEach(async () => {
    evicted.length = 0;
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        Business,
        BusinessMembership,
        ApiKey,
        UserAccount,
        Session,
        AiConfig,
        AiAgent,
        KnowledgeDocument,
        WorkforceCustomer,
        WorkforceHire,
        WorkforceUsage,
        Integration,
        SyncConfig,
        ShopifyStore,
        ShopifyCheckout,
      ],
      synchronize: true,
    });
    await ds.initialize();
    const gateway = { evictApiKey: (id: string) => evicted.push(id) };
    businesses = new BusinessService(
      ds.getRepository(Business),
      ds.getRepository(BusinessMembership),
      ds.getRepository(ApiKey),
      ds.getRepository(Session),
      { get: (token: unknown) => (token === StorageService ? { iterateFiles: () => [] } : gateway) } as never,
    );
  });
  afterEach(() => ds.destroy());

  const keyOf = (businessId: string) =>
    ds.getRepository(ApiKey).save({
      name: 'k',
      keyHash: businessId.replace(/-/g, '').padEnd(64, '0'),
      keyPrefix: 'owa_k1_abcd',
      role: ApiKeyRole.OPERATOR,
      businessId,
      allowedFeatures: ['conversations'],
      isActive: true,
    } as Partial<ApiKey>);

  it('is left out by background jobs while numbers of an earlier deletion remain', async () => {
    const gone = await businesses.create({ name: 'Gone' });
    const stays = await businesses.create({ name: 'Stays' });
    const sessions = ds.getRepository(Session);
    await sessions.save({ name: 'gone-1', businessId: gone.id });
    await sessions.save({ name: 'stays-1', businessId: stays.id });
    await sessions.save({ name: 'owner-1', businessId: null });
    // Deleted before numbers were deleted with the business: only its row went.
    await ds.getRepository(Business).delete({ id: gone.id });

    expect(await businesses.suspendedIds()).toEqual([gone.id]);
  });

  it('stays switched off, and left out, when deleting its numbers fails', async () => {
    const gone = await businesses.create({ name: 'Gone' });
    await ds.getRepository(Session).save({ name: 'stuck-1', businessId: gone.id });
    const stuck = { delete: () => Promise.reject(new Error('engine stuck')) };
    const svc = new BusinessService(
      ds.getRepository(Business),
      ds.getRepository(BusinessMembership),
      ds.getRepository(ApiKey),
      ds.getRepository(Session),
      { get: (token: unknown) => (token === SessionService ? stuck : { evictApiKey: () => undefined }) } as never,
    );

    await expect(svc.remove(gone.id)).rejects.toThrow('engine stuck');

    expect((await ds.getRepository(Business).findOneByOrFail({ id: gone.id })).isActive).toBe(false);
    expect(await svc.suspendedIds()).toEqual([gone.id]);
  });

  it('still lists a suspended business once', async () => {
    const paused = await businesses.create({ name: 'Paused' });
    await businesses.update(paused.id, { isActive: false });
    await ds.getRepository(Session).save({ name: 'paused-1', businessId: paused.id });

    expect(await businesses.suspendedIds()).toEqual([paused.id]);
  });

  it('closes the live connections of its keys', async () => {
    const gone = await businesses.create({ name: 'Gone' });
    const other = await businesses.create({ name: 'Other' });
    const key = await keyOf(gone.id);
    await keyOf(other.id);

    await businesses.remove(gone.id);

    expect(evicted).toEqual([key.id]);
    expect((await ds.getRepository(ApiKey).findOneByOrFail({ id: key.id })).isActive).toBe(false);
  });

  // FUNC-08: the Default business holds the owner's own data; deleting it would erase that data.
  it('refuses to delete the Default business, or to move it off its slug first', async () => {
    const def = await businesses.getOrCreateDefaultBusiness();
    await expect(businesses.remove(def.id)).rejects.toThrow(ConflictException);
    await expect(businesses.update(def.id, { slug: 'other' })).rejects.toThrow(ConflictException);
    expect((await businesses.getOrCreateDefaultBusiness()).id).toBe(def.id);
  });
});
