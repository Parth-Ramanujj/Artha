import { DataSource, type DataSourceOptions } from 'typeorm';
import { AddAiCallOpenUnique1792600000000 } from '../../database/migrations/1792600000000-AddAiCallOpenUnique';
import { AiCallingService } from './ai-calling.service';
import { AiCall, AiCallStatus } from './entities/ai-call.entity';
import { AiCallBatch } from './entities/ai-call-batch.entity';
import { VoiceAgent } from './entities/voice-agent.entity';

// SQLite writes one after another; only Postgres shows two requests really passing each other (the CI job runs it).
const postgres = process.env.DATABASE_TYPE === 'postgres';
const SCHEMA = 'ai_call_open_unique_spec';
const connection: DataSourceOptions = postgres
  ? {
      type: 'postgres',
      host: process.env.DATABASE_HOST,
      port: Number(process.env.DATABASE_PORT ?? 5432),
      username: process.env.DATABASE_USERNAME,
      password: process.env.DATABASE_PASSWORD,
      database: process.env.DATABASE_NAME,
      schema: SCHEMA,
      extra: { options: `-c search_path=${SCHEMA},public` },
    }
  : { type: 'better-sqlite3', database: ':memory:' };

describe(`one open call per number (${connection.type})`, () => {
  let ds: DataSource;
  let calling: AiCallingService;

  beforeEach(async () => {
    if (postgres) {
      const admin = await new DataSource({ ...connection, schema: undefined } as DataSourceOptions).initialize();
      await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
      await admin.query(`CREATE SCHEMA ${SCHEMA}`);
      await admin.destroy();
    }
    ds = new DataSource({ ...connection, entities: [AiCall, AiCallBatch, VoiceAgent], synchronize: true });
    await ds.initialize();
    const none = { find: () => Promise.resolve([]), findOne: () => Promise.resolve(null) } as never;
    calling = new AiCallingService(
      ds.getRepository(VoiceAgent),
      ds.getRepository(AiCall),
      ds.getRepository(AiCallBatch),
      none,
      none,
      none,
      {} as never,
    );
    await calling.getDefaultAgent('b1');
  });
  afterEach(async () => {
    if (postgres) await ds.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await ds.destroy();
  });

  const calls = () => ds.getRepository(AiCall);
  const row = (status: AiCallStatus, extra: Partial<AiCall> = {}) =>
    calls().save(calls().create({ businessId: 'b1', agentId: 'a', phone: '+919876543210', status, ...extra }));

  it('queues a number once when asked many times at the same moment', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => calling.queueCall('b1', { phone: '9876543210' })),
    );
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results)
      if (r.status === 'rejected') expect(String(r.reason)).toMatch(/already has a call queued or in progress/);
    expect(await calls().count()).toBe(1);
  });

  it('says so when the check before saving missed the other call', async () => {
    await row(AiCallStatus.QUEUED);
    jest.spyOn(calls(), 'findOne').mockResolvedValueOnce(null);
    await expect(calling.queueCall('b1', { phone: '9876543210' })).rejects.toThrow(/already has a call queued/);
  });

  it('starts a list whose number was queued elsewhere meanwhile, skipping that number', async () => {
    await row(AiCallStatus.QUEUED);
    jest.spyOn(calls(), 'find').mockResolvedValueOnce([]);
    const contacts = [{ phone: '9876543210' }, { phone: '9876543211' }] as never;
    expect(await calling.createBatch('b1', { name: 'List', contacts })).toMatchObject({ queued: 1, skipped: 1 });
    expect(await ds.getRepository(AiCallBatch).count()).toBe(1);
  });

  it('finds a name whatever its capital letters', async () => {
    await row(AiCallStatus.QUEUED, { contactName: 'Ramesh Patel' });
    expect(await calling.listCalls('b1', { search: 'ramesh PATEL' })).toMatchObject({ total: 1 });
  });

  it('leaves finished calls, browser calls and other businesses alone', async () => {
    await row(AiCallStatus.QUEUED);
    await row(AiCallStatus.COMPLETED);
    await row(AiCallStatus.SKIPPED);
    await row(AiCallStatus.QUEUED, { businessId: 'b2' });
    for (let i = 0; i < 2; i++) await row(AiCallStatus.IN_PROGRESS, { phone: 'browser', channel: 'browser' });
    expect(await calls().count()).toBe(6);
  });

  it('cancels duplicates that were already there, keeping the call furthest along', async () => {
    const migration = new AddAiCallOpenUnique1792600000000();
    const runner = ds.createQueryRunner();
    await migration.down(runner);
    const queued = await row(AiCallStatus.QUEUED);
    const live = await row(AiCallStatus.IN_PROGRESS);
    const other = await row(AiCallStatus.QUEUED, { phone: '+919876543211' });
    const done = await row(AiCallStatus.COMPLETED);
    await migration.up(runner);
    await migration.up(runner); // safe to run again
    const status = async (id: string) => (await calls().findOneByOrFail({ id })).status;
    expect(await status(queued.id)).toBe(AiCallStatus.CANCELED);
    expect(await status(live.id)).toBe(AiCallStatus.IN_PROGRESS);
    expect(await status(other.id)).toBe(AiCallStatus.QUEUED);
    expect(await status(done.id)).toBe(AiCallStatus.COMPLETED);
    await expect(row(AiCallStatus.QUEUED)).rejects.toThrow(/unique/i);
    await runner.release();
  });
});
