import { DataSource } from 'typeorm';
import { AddSellerHub1794000000000 } from '../1794000000000-AddSellerHub';
import { AddSellerCatalogAndOrders1794300000000 } from '../1794300000000-AddSellerCatalogAndOrders';
import { SellerChannel } from '../../../modules/seller-hub/entities/seller-channel.entity';
import { SellerPlatform } from '../../../modules/seller-hub/entities/seller-platform.entity';
import { SEED_PLATFORMS } from '../../../modules/seller-hub/seller-platforms';

describe('AddSellerHub migration', () => {
  it('creates tables the entities can read and write, and drops them cleanly on down', async () => {
    const ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SellerPlatform, SellerChannel],
      migrations: [],
    });
    await ds.initialize();
    const qr = ds.createQueryRunner();

    await new AddSellerHub1794000000000().up(qr);
    await new AddSellerHub1794000000000().up(qr); // idempotent
    await new AddSellerCatalogAndOrders1794300000000().up(qr); // adds a column that SellerChannel has

    const [amazon] = SEED_PLATFORMS;
    await ds.getRepository(SellerPlatform).insert({ ...amazon });
    const platform = await ds.getRepository(SellerPlatform).findOneByOrFail({ id: 'amazon-in' });
    expect(platform).toMatchObject({ ...amazon, isActive: true, sortOrder: 0 });
    expect(platform.capabilities).toEqual(['createListing', 'updatePrice', 'updateStock', 'pullOrders']);
    expect(platform.createdAt).toBeInstanceOf(Date);

    const channels = ds.getRepository(SellerChannel);
    await channels.insert({ businessId: 'biz-1', platformId: 'amazon-in', doneSteps: [] });
    expect(await channels.findOneByOrFail({ businessId: 'biz-1' })).toMatchObject({
      platformId: 'amazon-in',
      status: 'not_started',
      appliedOn: null,
      sellerId: null,
      contact: null,
      notes: null,
    });
    await expect(channels.insert({ businessId: 'biz-1', platformId: 'amazon-in', doneSteps: [] })).rejects.toThrow(
      /UNIQUE/,
    );
    await channels.insert({ businessId: 'biz-2', platformId: 'amazon-in', doneSteps: [] });

    await new AddSellerCatalogAndOrders1794300000000().down(qr);
    await new AddSellerHub1794000000000().down(qr);
    expect(await qr.hasTable('seller_channels')).toBe(false);
    expect(await qr.hasTable('seller_platforms')).toBe(false);
    await ds.destroy();
  });
});
