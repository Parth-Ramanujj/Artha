import { DataSource } from 'typeorm';
import { ScrapeProfile, ScrapeProfileKey } from '../modules/scraper/entities/scrape-profile.entity';
import { emptyProfile } from '../modules/scraper/scraper-profile-data';
import { AddScrapeProfiles1793900000000 } from './migrations/1793900000000-AddScrapeProfiles';

describe('AddScrapeProfiles', () => {
  it('creates the tables the entities use, twice without harm, and removes them again', async () => {
    const ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [ScrapeProfile, ScrapeProfileKey],
    }).initialize();
    const runner = ds.createQueryRunner();
    const migration = new AddScrapeProfiles1793900000000();
    await migration.up(runner);
    await migration.up(runner);

    const profiles = ds.getRepository(ScrapeProfile);
    const keys = ds.getRepository(ScrapeProfileKey);
    const data = { ...emptyProfile(), about: 'Insurance advice' };
    await profiles.insert({ id: 'p1', businessId: 'b', name: 'Ravi Insurance', data });
    const read = await profiles.findOneByOrFail({ id: 'p1' });
    expect(read.data).toEqual(data);
    expect(read.search).toBe('');
    expect(read.updatedAt).toBeInstanceOf(Date);

    await keys.insert({ id: 'k1', businessId: 'b', linkKey: 'site:ravi.in', profileId: 'p1' });
    await expect(
      keys.insert({ id: 'k2', businessId: 'b', linkKey: 'site:ravi.in', profileId: 'p1' }),
    ).rejects.toThrow();
    // The same link belongs to another business's own profile.
    await keys.insert({ id: 'k3', businessId: 'other', linkKey: 'site:ravi.in', profileId: 'p9' });

    await migration.down(runner);
    expect(await runner.hasTable('scrape_profiles')).toBe(false);
    expect(await runner.hasTable('scrape_profile_keys')).toBe(false);
    await ds.destroy();
  });
});
