// archiver v8 is ESM-only (pulled in transitively via @Global StorageModule); stub for ts-jest CJS.
jest.mock('archiver', () => ({ TarArchive: jest.fn() }));

import { randomUUID } from 'crypto';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { getDataSourceToken } from '@nestjs/typeorm';
import { DataSource, EntityMetadata } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { AppModule } from './../src/app.module';
import { applyGlobalValidation } from './../src/config/app-validation';
import { AuthService } from './../src/modules/auth/auth.service';
import { FEATURE_IDS, PAGE_IDS, pagesReachRoute } from './../src/modules/auth/features';
import { TrialService } from './../src/modules/trial/trial.service';
import { ApiKeyRole } from './../src/modules/auth/entities/api-key.entity';
import { BusinessService } from './../src/modules/business/business.service';

/**
 * A demo or customer key must never see another business's data. Every table gets a marked row for the owner's
 * Default business, for another customer and for no business at all (the owner's older rows); then every GET route
 * is called with the key of an empty business. A new route or table is covered without touching this file.
 */
const MARK = 'LEAKMARK';
/** Need no key by design: the price list, and the unsubscribe link in a sales email. */
const PUBLIC_ROUTES = [/^\/api\/ai-workforce\/public\//, /^\/api\/sales-agent\/unsubscribe\//];
const isPrivate = (path: string) => !PUBLIC_ROUTES.some(p => p.test(path));

interface Owner {
  id: string;
  businessId: string | null;
  /** JSON columns hold lists in some tables and objects in others, so both shapes are tried. */
  json: (mark: string) => unknown;
}

function valueFor(col: ColumnMetadata, meta: EntityMetadata, owner: Owner, n: number): unknown {
  const mark = `${MARK}-${meta.tableName}-${n}`;
  const name = col.propertyName;
  if (/^(customer)?businessId$/i.test(name)) return owner.businessId;
  if (col.isPrimary) return col.isGenerated && col.generationStrategy === 'increment' ? undefined : owner.id;
  if (/^(session|account|campaign|contact|conversation|lead|agent|batch|config|partner)Id$/.test(name)) return owner.id;
  const type = typeof col.type === 'function' ? col.type.name.toLowerCase() : String(col.type);
  if (col.enum?.length) return col.enum[0];
  if (/json/.test(type)) return owner.json(mark) ?? (col.isNullable ? null : {});
  if (/bool/.test(type)) return true;
  if (/int|number|decimal|numeric|real|float|double/.test(type)) return n + 1;
  if (/date|time/.test(type) || /At$/.test(name)) return new Date();
  // Fixed words (status, role, type) keep their default: a made-up one breaks the code that reads it.
  if (typeof col.default === 'string') return undefined;
  return mark;
}

describe('A customer key and the data of other businesses (e2e)', () => {
  let app: INestApplication;
  let data: DataSource;
  let url: string;
  let demoKey: string;
  let adminKey: string;
  const realFetch = global.fetch;
  const routes: string[] = [];
  const changes: { method: 'post' | 'put' | 'patch' | 'delete'; path: string }[] = [];
  const owners: Owner[] = [];
  const notSeeded: string[] = [];

  // Not supertest: its new connection per request crashes Node on Windows after a few hundred of them.
  const send = async (method: string, path: string, key: string) => {
    const res = await realFetch(url + path, {
      method,
      headers: { 'X-API-Key': key, ...(method !== 'GET' && { 'Content-Type': 'application/json' }) },
      ...(method !== 'GET' && { body: '{}' }),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    return { status: res.status, body: await res.text() };
  };
  const get = (path: string, key: string) => send('GET', path, key);
  const plain = () => routes.filter(r => !r.includes(':'));

  let before: Map<string, string>;
  /** These answer with the clock, memory use, the request itself or a new sign-in link, so two calls always differ. */
  const VARIES = [/^\/api\/health/, /^\/api\/webhook-test/, /^\/api\/metrics/, /\/youtube\/connect$/];
  const stable = (body: string) =>
    body.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, 'T').replace(/"memoryUsage":\{[^}]*\}/g, '');

  beforeAll(async () => {
    global.fetch = () => Promise.reject(new Error('No network in this test'));
    // Background jobs change rows by themselves; here only the key's own requests may.
    const realInterval = global.setInterval;
    global.setInterval = (() => realInterval(() => undefined, 2 ** 30)) as unknown as typeof setInterval;
    const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = fixture.createNestApplication();
    applyGlobalValidation(app);
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
    global.setInterval = realInterval;

    const stack = (
      app.getHttpAdapter().getInstance() as {
        router: { stack: { route?: { path: string; methods: Record<string, boolean> } }[] };
      }
    ).router.stack;
    for (const { route } of stack) {
      if (typeof route?.path !== 'string' || /[*{]/.test(route.path)) continue;
      if (route.methods.get) routes.push(route.path);
      for (const method of ['post', 'put', 'patch', 'delete'] as const) {
        if (route.methods[method]) changes.push({ method, path: route.path });
      }
    }

    const businesses = app.get(BusinessService);
    const other = await businesses.create({ name: 'Other customer' });
    const demo = await businesses.create({ name: 'Demo' });
    owners.push(
      { id: randomUUID(), businessId: (await businesses.getOrCreateDefaultBusiness()).id, json: m => [m] },
      { id: randomUUID(), businessId: other.id, json: m => ({ note: m }) },
      { id: randomUUID(), businessId: null, json: () => null },
    );

    const auth = app.get(AuthService);
    demoKey = (
      await auth.createApiKey({
        name: 'demo',
        role: ApiKeyRole.OPERATOR,
        businessId: demo.id,
        allowedFeatures: [...FEATURE_IDS],
      })
    ).rawKey;
    adminKey = (await auth.createApiKey({ name: 'owner', role: ApiKeyRole.ADMIN })).rawKey;

    before = new Map();
    for (const path of plain().filter(p => !VARIES.some(v => v.test(p))))
      before.set(path, stable((await get(path, demoKey)).body));

    data = app.get<DataSource>(getDataSourceToken('data'));
    for (const meta of data.entityMetadatas) {
      // seller_platforms is one list for the whole server: every key may read it, so a marked row there is no leak.
      if (meta.tableName === 'businesses' || meta.tableName === 'seller_platforms') continue;
      for (const [n, owner] of owners.entries()) {
        const row = Object.fromEntries(meta.columns.map(c => [c.propertyName, valueFor(c, meta, owner, n)]));
        await data
          .createQueryBuilder()
          .insert()
          .into(meta.target)
          .values(row)
          .updateEntity(false)
          .execute()
          // A table whose rows always belong to a business refuses the owner's row without one.
          .catch((err: Error) => owner.businessId && notSeeded.push(`${meta.tableName}: ${err.message}`));
      }
    }
  }, 300_000);

  afterAll(async () => {
    global.fetch = realFetch;
    await app?.close().catch(() => undefined);
  });

  it('puts a row of another business in every table', () => {
    expect(routes.length).toBeGreaterThan(200);
    expect(notSeeded).toEqual([]);
  });

  it('shows no row of another business on any GET route', async () => {
    const leaks: string[] = [];
    for (const route of routes.filter(isPrivate)) {
      for (const owner of owners) {
        const path = route.replace(/:\w+/g, owner.id);
        for (const query of ['', `?sessionId=${owner.id}`, `?businessId=${owner.businessId ?? owner.id}`]) {
          const { status, body } = await get(path + query, demoKey);
          if (status < 300 && body.includes(MARK)) {
            leaks.push(`${route}${query && query.split('=')[0]} → ${body.match(/LEAKMARK-[\w-]+/)?.[0]}`);
          }
        }
      }
    }
    expect([...new Set(leaks)]).toEqual([]);
  }, 600_000);

  it('gives the same answer whether or not other businesses have data', async () => {
    const changed: string[] = [];
    for (const path of before.keys()) {
      const now = stable((await get(path, demoKey)).body);
      if (now !== before.get(path))
        changed.push(`${path}\n  before: ${before.get(path)?.slice(0, 300)}\n  after: ${now.slice(0, 300)}`);
    }
    expect(changed).toEqual([]);
  }, 300_000);

  it('lets a key limited to one page reach that page only', async () => {
    const auth = app.get(AuthService);
    const business = await app.get(BusinessService).create({ name: 'One page' });
    for (const page of ['/leads', '/sessions']) {
      const { rawKey } = await auth.createApiKey({
        name: 'one page',
        role: ApiKeyRole.OPERATOR,
        businessId: business.id,
        allowedFeatures: [page],
      });
      const open: string[] = [];
      let closed = 0;
      for (const { method, path } of [...routes.map(path => ({ method: 'get', path })), ...changes]) {
        if (pagesReachRoute([page], method.toUpperCase(), path)) continue;
        const url = path.replace(/:\w+/g, randomUUID());
        if (!(await send(method.toUpperCase(), url, '')).body.includes('API key is required')) continue;
        if ((await send(method.toUpperCase(), url, rawKey)).status === 403) closed++;
        else open.push(`${method} ${path}`);
      }
      expect(open).toEqual([]);
      expect(closed).toBeGreaterThan(400);
    }
  }, 300_000);

  it('shows a new trial with every page nothing at all of another business', async () => {
    const { rawKey } = await app.get(TrialService, { strict: false }).start({
      name: 'Every page',
      pages: [...PAGE_IDS],
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const leaks: string[] = [];
    let opened = 0;
    for (const path of plain().filter(p => isPrivate(p) && pagesReachRoute([...PAGE_IDS], 'GET', p))) {
      const { status, body } = await get(path, rawKey);
      if (status === 200) opened++;
      if (body.includes(MARK)) leaks.push(path);
    }
    expect(leaks).toEqual([]);
    expect(opened).toBeGreaterThan(100);
  }, 300_000);

  it('would have noticed: the owner does see the marked rows', async () => {
    let seen = 0;
    for (const path of plain()) if ((await get(path, adminKey)).body.includes(MARK)) seen++;
    expect(seen).toBeGreaterThan(20);
  }, 300_000);

  it('changes and deletes nothing of another business', async () => {
    const rows = async () => {
      const all: Record<string, unknown[]> = {};
      for (const meta of data.entityMetadatas) {
        const key = meta.primaryColumns.map(c => `"${c.databaseName}"`).join(', ');
        const found = await data.query<Record<string, unknown>[]>(`SELECT * FROM "${meta.tableName}" ORDER BY ${key}`);
        all[meta.tableName] = found.filter(row => owners.some(o => Object.values(row).includes(o.id)));
      }
      return all;
    };
    const untouched = await rows();
    const leaks: string[] = [];
    for (const { method, path } of changes.filter(c => c.path.includes(':') && isPrivate(c.path))) {
      for (const owner of owners) {
        const res = await send(method.toUpperCase(), path.replace(/:\w+/g, owner.id), demoKey);
        if (res.status < 300 && res.body.includes(MARK)) leaks.push(`${method} ${path}`);
      }
    }
    expect([...new Set(leaks)]).toEqual([]);
    expect(await rows()).toEqual(untouched);
  }, 600_000);
});
