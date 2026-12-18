import { DataSource } from 'typeorm';
import { InfraController } from './infra.controller';

type Row = Record<string, unknown>;

/** Every table of the app, made by the real migrations. A new table or column is in these checks by itself. */
describe('a backup holds everything and brings it back', () => {
  const src = `${__dirname}/../..`;
  const open = () =>
    new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: ['modules', 'engine', 'core'].map(dir => `${src}/${dir}/**/*.entity.ts`),
      migrations: [`${src}/database/migrations/*.ts`],
      migrationsRun: true,
    }).initialize();
  const controller = (ds: DataSource) => {
    const config = { get: (_key: string, fallback?: unknown) => fallback };
    const rest = Array.from({ length: 5 }, () => ({}));
    return new (InfraController as unknown as new (...a: unknown[]) => InfraController)(config, {}, ds, ...rest);
  };

  let from: DataSource;
  let to: DataSource;
  let tables: string[];
  beforeAll(async () => {
    [from, to] = [await open(), await open()];
    const found = await from.query<{ name: string }[]>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'messages_fts%' AND name <> 'migrations'`,
    );
    tables = found.map(t => t.name);
  }, 60_000);
  afterAll(() => Promise.all([from, to].map(ds => ds.destroy())));

  const rows = (ds: DataSource, table: string) => ds.query<Row[]>(`SELECT * FROM "${table}"`);
  const all = async (ds: DataSource) =>
    Object.fromEntries(await Promise.all(tables.map(async t => [t, await rows(ds, t)] as const)));

  /** One row with a value in every column, in the form SQLite keeps it. */
  const fill = async (ds: DataSource, table: string) => {
    const columns = await ds.query<{ name: string; type: string }[]>(`PRAGMA table_info("${table}")`);
    const value = ({ name, type }: { name: string; type: string }) => {
      if (/int|bool|float|real|numeric/i.test(type)) return 1;
      if (/date|time/i.test(type)) return '2026-01-02 03:04:05.678';
      if (/^(sessionId|session_id|businessId)$/.test(name)) return 'parent';
      if (name === 'id') return 'parent';
      return `${table}.${name}`;
    };
    const names = columns.map(c => `"${c.name}"`).join(', ');
    const marks = columns.map(() => '?').join(', ');
    await ds.query(`INSERT INTO "${table}" (${names}) VALUES (${marks})`, columns.map(value));
  };

  it('every column of every table, also into a database that already has other data', async () => {
    expect(tables.length).toBeGreaterThan(95);
    for (const ds of [from, to]) {
      await ds.query('PRAGMA foreign_keys = OFF');
      for (const t of tables) await fill(ds, t);
      await ds.query(`UPDATE sessions SET name = 'shop'`);
      await ds.query('PRAGMA foreign_keys = ON');
    }
    await to.query(`UPDATE deals SET title = 'old'`);
    const before = await all(from);

    const dump = JSON.parse(JSON.stringify(await controller(from).exportData())) as { tables: Record<string, Row[]> };
    const result = await controller(to).importData({ tables: dump.tables });

    expect(result).toMatchObject({ imported: true, warnings: [] });
    expect(await all(to)).toEqual(before);
  });

  it('a file made before the other tables were added leaves them alone, and says so', async () => {
    const before = await all(to);
    const { sessions, messages } = (await controller(to).exportData()).tables;
    const result = await controller(to).importData({ tables: { sessions, messages } });

    expect(result.imported).toBe(true);
    expect(result.notices.join()).toContain('workflow_leads');
    const after = await all(to);
    expect(after.deals).toEqual(before.deals);
    expect(after.workflow_leads).toEqual(before.workflow_leads);
    expect(after.webhooks).toEqual([]);
  });

  it('changes nothing when the file has a table this version does not know', async () => {
    const before = await all(to);
    const { tables: dump } = await controller(from).exportData();
    const result = await controller(to).importData({ tables: { ...dump, from_the_future: [{ id: '1' }] } });

    expect(result.imported).toBe(false);
    expect(result.warnings.join()).toContain('from_the_future');
    expect(await all(to)).toEqual(before);
  });

  it('takes the times, booleans and objects of a Postgres backup', async () => {
    const { tables: dump } = await controller(from).exportData();
    const [session] = dump.sessions;
    Object.assign(session, { createdAt: '2026-01-02T03:04:05.678Z', config: { a: [1] } });
    Object.assign(dump.webhooks[0], { active: true });
    const result = await controller(to).importData({ tables: dump });

    expect(result.warnings).toEqual([]);
    const [saved] = await rows(to, 'sessions');
    expect(saved).toMatchObject({ createdAt: '2026-01-02 03:04:05.678', config: '{"a":[1]}' });
    expect((await rows(to, 'webhooks'))[0].active).toBe(1);
  });
});
