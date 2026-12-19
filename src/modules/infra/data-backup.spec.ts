import { readFileSync } from 'node:fs';
import { DataSource } from 'typeorm';
import { DateTransformer } from '../../common/transformers/date.transformer';
import { importTables } from './data-backup';
import { InfraController } from './infra.controller';

type Row = Record<string, unknown>;

/** Every table of the app, made by the real migrations. A new table or column is in these checks by itself. */
describe('a backup holds everything and brings it back', () => {
  const src = `${__dirname}/../..`;
  // The list of the app itself: a module missing there would be missing from the real backup too.
  const app = readFileSync(`${src}/app.module.ts`, 'utf8');
  const data = app.slice(app.indexOf("name: 'data'"));
  const entities = [...data.matchAll(/__dirname \+ '([^']+\.entity)\{/g)].map(found => `${src}${found[1]}.ts`);
  const open = () =>
    new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities,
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

  /** One row with a value in every column, in the form the app keeps it; `mark` makes the rows of two databases differ. */
  const fill = async (ds: DataSource, table: string, mark: number) => {
    const entity = ds.entityMetadatas.find(m => m.tableName === table);
    const columns = await ds.query<{ name: string; type: string }[]>(`PRAGMA table_info("${table}")`);
    const value = ({ name, type }: { name: string; type: string }) => {
      const column = entity?.columns.find(c => c.databaseName === name);
      if (column?.transformer === DateTransformer) return `2026-01-0${mark}T03:04:05.678Z`;
      if (column && ds.driver.normalizeType(column) === 'datetime') return `2026-01-0${mark} 03:04:05.678`;
      if (/int|bool|float|real|numeric/i.test(type)) return mark;
      if (/^(id|sessionId|session_id|businessId)$/.test(name)) return `parent${mark}`;
      return `${table}.${name}.${mark}`;
    };
    const names = columns.map(c => `"${c.name}"`).join(', ');
    const marks = columns.map(() => '?').join(', ');
    await ds.query(`INSERT INTO "${table}" (${names}) VALUES (${marks})`, columns.map(value));
  };

  it('every column of every table, also into a database that already has other data', async () => {
    expect(tables.length).toBeGreaterThan(95);
    for (const [i, ds] of [from, to].entries()) {
      await ds.query('PRAGMA foreign_keys = OFF');
      for (const t of tables) await fill(ds, t, i + 1);
      await ds.query(`UPDATE sessions SET name = 'shop'`);
      await ds.query('PRAGMA foreign_keys = ON');
    }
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
    const before = await all(from);
    // Postgres gives every time as a real one, which the file holds with a T and a Z.
    const file = JSON.stringify((await controller(from).exportData()).tables).replace(
      /"(2026-01-01) (03:04:05\.678)"/g,
      '"$1T$2Z"',
    );
    const dump = JSON.parse(file) as Record<string, Row[]>;
    Object.assign(dump.webhooks[0], { active: true });
    Object.assign(dump.sessions[0], { config: { a: [1] } });
    const result = await controller(to).importData({ tables: dump });

    expect(result.warnings).toEqual([]);
    Object.assign(before.sessions[0], { config: '{"a":[1]}' });
    expect(await all(to)).toEqual(before);
  });

  it('holds what may have been sent after the backup was made, so nobody gets it twice', async () => {
    const { tables: dump } = await controller(from).exportData();
    const [campaign] = dump.campaigns;
    const [mail] = dump.sales_agent_outbox;
    dump.campaigns = [
      { ...campaign, id: 'c1', status: 'running' },
      { ...campaign, id: 'c2', status: 'completed' },
    ];
    dump.sales_agent_outbox = [
      { ...mail, id: 'm1', status: 'approved' },
      { ...mail, id: 'm2', status: 'approved', sendAt: new Date(Date.now() + 3_600_000).toISOString() },
      { ...mail, id: 'm3', status: 'sent' },
    ];
    const result = await controller(to).importData({ tables: dump });

    expect(result.notices.join()).toContain('1 running campaign');
    expect((await rows(to, 'campaigns')).map(c => c.status)).toEqual(['paused', 'completed']);
    const held = (await rows(to, 'sales_agent_outbox')).map(m => m.status);
    expect(held).toEqual(['pending_review', 'approved', 'sent']);
  });

  it('merges the duplicates of a backup made before the database refused them', async () => {
    const { tables: dump } = await controller(from).exportData();
    const lead = { ...dump.workflow_leads[0], mainService: 'general', status: 'new', metadata: null };
    dump.workflow_leads = ['l1', 'l2'].map(id => ({ ...lead, id, leadNumber: id }));
    const prospect = { ...dump.sales_agent_prospects[0], status: 'new', phone: '919811000001' };
    dump.sales_agent_prospects = ['p1', 'p2'].map(id => ({ ...prospect, id }));
    const result = await controller(to).importData({ tables: dump });

    expect(result).toMatchObject({ imported: true, warnings: [] });
    const leads = await rows(to, 'workflow_leads');
    expect(leads.map(l => l.id)).toEqual(['l1']);
    expect(leads[0].metadata).toContain('"id":"l2"');
    expect((await rows(to, 'sales_agent_prospects')).map(p => p.id)).toEqual(['p1']);
    const rules = await to.query<Row[]>(`SELECT name FROM sqlite_master WHERE name LIKE 'UQ_sales_prospects_%'`);
    expect(rules).toHaveLength(2);
  });

  it('does not empty a table here that the source could not read', async () => {
    const before = await rows(to, 'deals');
    const source = await open();
    await source.query('ALTER TABLE deals RENAME TO deals_away');
    await fill(source, 'lid_mappings', 1);
    const dump = await controller(source).exportData();
    await source.destroy();

    expect(dump.skippedTables).toEqual(['deals']);
    expect((await controller(to).importData({ tables: dump.tables })).notices.join()).toContain('deals');
    expect(await rows(to, 'deals')).toEqual(before);
  });
});

it('fills a Postgres table from a SQLite backup', async () => {
  const columns = [
    { name: 'id', type: 'character varying' },
    { name: 'createdAt', type: 'timestamp without time zone' },
  ];
  const query = jest.fn((sql: string, _values?: unknown[]) =>
    Promise.resolve(sql.includes('information_schema') ? columns : []),
  );
  const connection = { options: { type: 'postgres' }, entityMetadatas: [{ tableName: 'deals', foreignKeys: [] }] };
  const deals = [{ id: 'd1', createdAt: '2026-01-02 03:04:05.678' }];
  const result = await importTables({ connection, query } as never, { deals });

  expect(result).toEqual({ counts: { deals: 1 }, warnings: [], notices: [] });
  expect(query).toHaveBeenLastCalledWith('INSERT INTO "deals" ("id", "createdAt") VALUES ($1, $2)', [
    'd1',
    new Date('2026-01-02T03:04:05.678Z'),
  ]);
});
