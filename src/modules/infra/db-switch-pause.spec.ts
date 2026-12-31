import { ServiceUnavailableException, type ExecutionContext } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { ShutdownService } from '../../common/services/shutdown.service';
import type { SessionService } from '../session/session.service';
import { DbSwitchWriteGuard } from './db-switch-write.guard';

// DB-01: the switch copied a snapshot while the app kept writing to the old database; those writes
// never reached Supabase. No Postgres runs in tests, so the copy runs against fakes that record SQL.
const log: string[] = [];
jest.mock('typeorm', () => {
  const actual = jest.requireActual<object>('typeorm');
  class FakeDataSource {
    isInitialized = false;
    initialize() {
      this.isInitialized = true;
      return Promise.resolve(this);
    }
    runMigrations() {
      return Promise.resolve([]);
    }
    destroy() {
      return Promise.resolve();
    }
    query(sql: string) {
      if (sql.includes('information_schema.tables')) return Promise.resolve([{ table_name: 'messages' }]);
      return Promise.resolve([]);
    }
    createQueryRunner() {
      return fakeRunner('dst');
    }
  }
  return { ...actual, DataSource: FakeDataSource };
});

function fakeRunner(name: string) {
  let open = false;
  return {
    get isTransactionActive() {
      return open;
    },
    connect: () => Promise.resolve(),
    release: () => Promise.resolve(),
    startTransaction: () => {
      open = true;
      log.push(`${name}: begin`);
      return Promise.resolve();
    },
    commitTransaction: () => {
      open = false;
      log.push(`${name}: commit`);
      return Promise.resolve();
    },
    rollbackTransaction: () => {
      open = false;
      log.push(`${name}: rollback`);
      return Promise.resolve();
    },
    query: (sql: string) => {
      log.push(`${name}: ${sql.split(' ').slice(0, 2).join(' ')}`);
      return Promise.resolve(sql.includes('json_agg') ? [{ rows: '[]' }] : []);
    },
  };
}

describe('Database switch pauses writes (DB-01)', () => {
  beforeEach(() => {
    log.length = 0;
    Object.assign(process.env, {
      DATABASE_TYPE: 'postgres',
      SUPABASE_DB_URL: 'postgresql://u:p@db.example:5432/postgres',
      RENDER_DB_EXPIRES_AT: '2030-01-01T00:00:00Z',
    });
    delete process.env.DB_SWITCH_ACTIVE;
  });
  afterEach(() => {
    delete process.env.SUPABASE_DB_URL;
    delete process.env.RENDER_DB_EXPIRES_AT;
  });

  const make = () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { DbSwitchService } = require('./db-switch.service') as typeof import('./db-switch.service');
    const data = {
      options: {},
      query: (sql: string) =>
        Promise.resolve(sql.includes('information_schema.tables') ? [{ table_name: 'messages' }] : []),
      createQueryRunner: () => fakeRunner('src'),
    } as unknown as DataSource;
    const shutdown = jest.fn();
    const sessions = { onModuleDestroy: jest.fn(() => (log.push('numbers stopped'), Promise.resolve())) };
    const svc = new DbSwitchService(
      data,
      { options: {} } as DataSource,
      { shutdown } as unknown as ShutdownService,
      sessions as unknown as SessionService,
    );
    return { svc, shutdown };
  };

  it('stops numbers, locks before reading, and lets no waiting write reach the old database', async () => {
    const { svc, shutdown } = make();
    await svc.switchNow();

    const at = (entry: string) => log.findIndex(l => l.startsWith(entry));
    expect(at('numbers stopped')).toBeLessThan(at('src: begin'));
    expect(at('src: LOCK')).toBeGreaterThan(at('src: begin'));
    expect(at('src: LOCK')).toBeLessThan(at('src: SELECT COALESCE(json_agg(t),'));
    expect(at('src: SELECT pg_cancel_backend(pid)')).toBeGreaterThan(at('dst: commit'));
    expect(log).toContain('src: rollback');
    expect(log).not.toContain('src: commit');
    expect(svc.blocksWrites()).toBe(true); // stays paused until the restart
    expect(shutdown).toHaveBeenCalled();
  });

  it('answers changes with 503 while paused, and lets reads through', () => {
    const paused = { blocksWrites: () => true } as never;
    const ctx = (method: string) =>
      ({
        getType: () => 'http',
        switchToHttp: () => ({ getRequest: () => ({ method }) }),
      }) as unknown as ExecutionContext;
    expect(() => new DbSwitchWriteGuard(paused).canActivate(ctx('POST'))).toThrow(ServiceUnavailableException);
    expect(new DbSwitchWriteGuard(paused).canActivate(ctx('GET'))).toBe(true);
    expect(new DbSwitchWriteGuard({ blocksWrites: () => false } as never).canActivate(ctx('POST'))).toBe(true);
  });
});
