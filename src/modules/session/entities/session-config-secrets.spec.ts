import { DataSource } from 'typeorm';
import { Session } from './session.entity';

describe('Session.config Cloud API credentials at rest (SEC-06)', () => {
  let ds: DataSource;
  const prev = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;

  beforeEach(async () => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'test-key-for-session-config';
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [Session], synchronize: true });
    await ds.initialize();
  });
  afterEach(async () => {
    await ds.destroy();
    if (prev === undefined) delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
    else process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = prev;
  });

  it('stores the token, app secret and verify token encrypted, and reads them back as plain text', async () => {
    const repo = ds.getRepository(Session);
    const config = {
      autoRejectCalls: true,
      cloudApi: { accessToken: 'EAAG-token', appSecret: 'app-secret', verifyToken: 'verify', phoneNumberId: '123' },
    };
    const saved = await repo.save(repo.create({ name: 'cloud-1', config }));

    const [raw] = (await ds.query(`SELECT "config" FROM "sessions" WHERE "id" = ?`, [saved.id])) as Array<{
      config: string;
    }>;
    const stored = JSON.parse(raw.config) as { cloudApi: Record<string, string>; autoRejectCalls: boolean };
    expect(stored.cloudApi.accessToken).toMatch(/^v1\./);
    expect(stored.cloudApi.appSecret).toMatch(/^v1\./);
    expect(stored.cloudApi.verifyToken).toMatch(/^v1\./);
    expect(stored.cloudApi.phoneNumberId).toBe('123');
    expect(raw.config).not.toContain('EAAG-token');
    expect(stored.autoRejectCalls).toBe(true);

    expect((await repo.findOneByOrFail({ id: saved.id })).config).toEqual(config);
  });

  it('still reads a session saved before encryption, with plain-text credentials', async () => {
    const repo = ds.getRepository(Session);
    const saved = await repo.save(repo.create({ name: 'old', config: {} }));
    await ds.query(`UPDATE "sessions" SET "config" = ? WHERE "id" = ?`, [
      JSON.stringify({ cloudApi: { accessToken: 'plain-old' } }),
      saved.id,
    ]);
    expect((await repo.findOneByOrFail({ id: saved.id })).config).toEqual({ cloudApi: { accessToken: 'plain-old' } });
  });
});
