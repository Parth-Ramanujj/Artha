import { DataSource } from 'typeorm';
import { WorkforceUsage } from '../modules/ai-workforce/entities/workforce-usage.entity';
import { AddWorkforceUsage1793200000000 } from './migrations/1793200000000-AddWorkforceUsage';

describe('AddWorkforceUsage', () => {
  it('creates the table the entity uses, twice without harm, and removes it again', async () => {
    const ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [WorkforceUsage],
    }).initialize();
    const runner = ds.createQueryRunner();
    const migration = new AddWorkforceUsage1793200000000();
    await migration.up(runner);
    await migration.up(runner);
    await ds.getRepository(WorkforceUsage).insert({ id: 'p1', businessId: 'b', metric: 'posts' });
    expect((await ds.getRepository(WorkforceUsage).findOneByOrFail({ id: 'p1' })).createdAt).toBeInstanceOf(Date);
    await migration.down(runner);
    expect(await runner.hasTable('workforce_usage')).toBe(false);
    await ds.destroy();
  });
});
