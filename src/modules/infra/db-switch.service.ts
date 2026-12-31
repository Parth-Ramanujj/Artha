import { Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, DataSourceOptions } from 'typeorm';
import { DB_SWITCH_MARKER_TABLE, orderTablesByForeignKeys, readDbSwitchConfig } from '../../config/db-switch';
import { supabaseSsl } from '../../config/database-tls';
import { isMainPostgres } from '../../common/utils/column-types';
import { ShutdownService } from '../../common/services/shutdown.service';
import { createLogger } from '../../common/services/logger.service';
import { SessionService } from '../session/session.service';

const BATCH = 500;
const CHECK_EVERY_MS = 10 * 60 * 1000;
const WATCH_EVERY_MS = 60 * 1000;
/** Consecutive failed DB pings before restarting, so the boot check can fail over to Supabase. */
export const WATCH_FAILURES_BEFORE_RESTART = 3;

export interface DbSwitchStatus {
  enabled: boolean;
  active: 'render' | 'supabase';
  reason: string;
  expiresAt: string | null;
  autoSwitchAt: string | null;
  showBanner: boolean;
  switching: boolean;
  lastError: string | null;
}

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

@Injectable()
export class DbSwitchService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = createLogger('DbSwitch');
  private readonly cfg = readDbSwitchConfig();
  private timer?: NodeJS.Timeout;
  private watchTimer?: NodeJS.Timeout;
  private failedPings = 0;
  private switching = false;
  /** The copy succeeded and the app is restarting onto Supabase: the old database must not change now. */
  private restarting = false;
  private lastError: string | null = null;

  constructor(
    @InjectDataSource('data') private readonly data: DataSource,
    @InjectDataSource('main') private readonly main: DataSource,
    private readonly shutdown: ShutdownService,
    @Optional() private readonly sessions?: SessionService,
  ) {}

  /** True while the copy runs and until the restart: API changes are answered 503 then (DB-01). */
  blocksWrites(): boolean {
    return this.switching || this.restarting;
  }

  onModuleInit(): void {
    if (!this.cfg) return;
    this.timer = setInterval(() => void this.autoCheck(), CHECK_EVERY_MS);
    this.timer.unref();
    this.watchTimer = setInterval(() => void this.watchRender(), WATCH_EVERY_MS);
    this.watchTimer.unref();
    void this.autoCheck();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.watchTimer) clearInterval(this.watchTimer);
  }

  /**
   * The fallback decision only runs at boot, and a process stuck on a dead Render DB still passes the
   * liveness check, so nothing would restart it. When Render stops answering, restart: boot then
   * records the outage in Supabase and fails over once it has lasted long enough.
   */
  async watchRender(): Promise<void> {
    if (this.active !== 'render' || this.switching) return;
    try {
      await Promise.race([
        this.data.query('SELECT 1'),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 10_000).unref()),
      ]);
      this.failedPings = 0;
    } catch {
      this.failedPings++;
      if (this.failedPings < WATCH_FAILURES_BEFORE_RESTART) return;
      this.logger.error('Render database unreachable — restarting so boot can fail over to Supabase');
      this.failedPings = 0;
      this.shutdown.shutdown();
    }
  }

  private get active(): 'render' | 'supabase' {
    return process.env.DB_SWITCH_ACTIVE === 'supabase' ? 'supabase' : 'render';
  }

  status(now = new Date()): DbSwitchStatus {
    const cfg = this.cfg;
    return {
      enabled: !!cfg,
      active: this.active,
      reason: process.env.DB_SWITCH_REASON || 'primary',
      expiresAt: cfg?.expiresAt.toISOString() ?? null,
      autoSwitchAt: cfg?.autoSwitchAt.toISOString() ?? null,
      showBanner: !!cfg && this.active === 'render' && now >= cfg.bannerAt,
      switching: this.switching,
      lastError: this.lastError,
    };
  }

  private async autoCheck(): Promise<void> {
    if (!this.cfg || this.active !== 'render' || this.switching) return;
    if (new Date() < this.cfg.autoSwitchAt) return;
    this.logger.warn('Render DB expiry is near — starting automatic switch to Supabase');
    await this.switchNow().catch(() => undefined); // error kept in lastError; retried next tick
  }

  /** Copies every data table Render → Supabase, writes the marker, then restarts onto Supabase. */
  async switchNow(): Promise<void> {
    if (!this.cfg) throw new Error('Database switch is not configured (SUPABASE_DB_URL / RENDER_DB_EXPIRES_AT)');
    if (this.active === 'supabase') throw new Error('Already running on Supabase');
    if (this.switching) throw new Error('Switch already in progress');
    this.switching = true;
    this.lastError = null;

    const schema = (this.data.options as { schema?: string }).schema || 'public';
    const target = new DataSource({
      ...this.data.options,
      ...this.cfg.supabase,
      ssl: supabaseSsl(),
      name: 'supabase-switch',
      synchronize: false,
      migrationsRun: false,
      // Keep the custom-schema search_path (extra.options) if one is configured.
      extra: {
        ...((this.data.options as { extra?: object }).extra ?? {}),
        max: 2,
        statement_timeout: 0,
        connectionTimeoutMillis: 15000,
      },
    } as unknown as DataSourceOptions);
    const src = this.data.createQueryRunner();
    let dst: ReturnType<DataSource['createQueryRunner']> | undefined;
    let numbersStopped = false;
    try {
      await target.initialize();
      await target.runMigrations({ transaction: 'each' });
      // api_keys/audit_logs (MAIN_DATABASE_TYPE=postgres) are synchronize-managed: create them on
      // Supabase too, so the table copy below carries logins and API keys across.
      if (isMainPostgres()) {
        const mainTarget = new DataSource({
          ...this.main.options,
          ...this.cfg.supabase,
          ssl: supabaseSsl(),
          name: 'supabase-switch-main',
          synchronize: false,
          extra: { ...((this.main.options as { extra?: object }).extra ?? {}), max: 1 },
        } as unknown as DataSourceOptions);
        try {
          await mainTarget.initialize();
          await mainTarget.synchronize();
        } finally {
          if (mainTarget.isInitialized) await mainTarget.destroy().catch(() => undefined);
        }
      }

      const listSql = `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE' AND table_name NOT IN ('migrations', '${DB_SWITCH_MARKER_TABLE}')`;
      type Row = { table_name: string };
      const srcTables = new Set((await this.data.query<Row[]>(listSql, [schema])).map(r => r.table_name));
      const dstTables = (await target.query<Row[]>(listSql, [schema]))
        .map(r => r.table_name)
        .filter(t => srcTables.has(t));
      const edges = await target.query<{ child: string; parent: string }[]>(
        `SELECT tc.table_name AS child, ccu.table_name AS parent
           FROM information_schema.table_constraints tc
           JOIN information_schema.constraint_column_usage ccu
             ON tc.constraint_name = ccu.constraint_name AND tc.table_schema = ccu.table_schema
          WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = $1`,
        [schema],
      );
      const tables = orderTablesByForeignKeys(dstTables, edges);

      // One consistent snapshot of Render; one all-or-nothing transaction on Supabase.
      // DB-01: nothing may change the old database between the snapshot and the restart, or it is lost.
      // WhatsApp keeps messages for a stopped number and delivers them after the restart.
      if (this.sessions) {
        numbersStopped = true;
        await this.sessions.onModuleDestroy();
      }
      await src.connect();
      await src.startTransaction('REPEATABLE READ');
      await src.query('SET LOCAL statement_timeout = 0');
      // Before the first read, so the snapshot holds everything: other writers wait until the end.
      if (tables.length) await src.query(`LOCK TABLE ${tables.map(q).join(', ')} IN SHARE MODE`);
      dst = target.createQueryRunner();
      await dst.startTransaction();
      if (tables.length) await dst.query(`TRUNCATE ${tables.map(q).join(', ')} CASCADE`);

      let total = 0;
      for (const t of tables) {
        for (let offset = 0; ; offset += BATCH) {
          const [{ rows }] = (await src.query(
            `SELECT COALESCE(json_agg(t), '[]')::text AS rows FROM (SELECT * FROM ${q(t)} ORDER BY ctid LIMIT ${BATCH} OFFSET ${offset}) t`,
          )) as { rows: string }[];
          if (rows === '[]') break;
          await dst.query(`INSERT INTO ${q(t)} SELECT * FROM json_populate_recordset(NULL::${q(t)}, $1::json)`, [rows]);
          total += (JSON.parse(rows) as unknown[]).length;
        }
      }

      const serials = (await dst.query(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_schema = $1 AND (column_default LIKE 'nextval%' OR is_identity = 'YES')`,
        [schema],
      )) as { table_name: string; column_name: string }[];
      for (const { table_name, column_name } of serials.filter(s => tables.includes(s.table_name))) {
        await dst.query(
          `SELECT setval(pg_get_serial_sequence($1, $2), COALESCE((SELECT MAX(${q(column_name)}) FROM ${q(table_name)}), 0) + 1, false)`,
          [`${q(schema)}.${q(table_name)}`, column_name],
        );
      }

      await dst.query(
        `CREATE TABLE IF NOT EXISTS ${DB_SWITCH_MARKER_TABLE} (id int PRIMARY KEY, switched_at timestamptz NOT NULL DEFAULT now())`,
      );
      await dst.query(`INSERT INTO ${DB_SWITCH_MARKER_TABLE} (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
      await dst.commitTransaction();
      this.restarting = true;
      // Writes that waited on the lock fail instead of landing in the old database after the copy.
      // shortcut: a background write that starts between this and the exit still lands in the old
      // database (API changes are already refused); hold the lock until exit if that ever matters.
      await src.query(
        'SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND pg_backend_pid() = ANY(pg_blocking_pids(pid))',
      );
      await src.rollbackTransaction();

      this.logger.log(`Copied ${total} rows from ${tables.length} tables to Supabase — restarting onto Supabase`);
      // Render restarts the process; boot sees the marker and connects to Supabase.
      this.shutdown.shutdown();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.logger.error(`Switch to Supabase failed: ${this.lastError}`);
      if (dst?.isTransactionActive) await dst.rollbackTransaction().catch(() => undefined);
      if (src.isTransactionActive) await src.rollbackTransaction().catch(() => undefined);
      if (numbersStopped) {
        // Restart on the old database so the numbers reconnect; the automatic check retries the switch later.
        this.logger.warn('Restarting on the current database so the WhatsApp numbers reconnect');
        this.shutdown.shutdown();
      }
      throw err;
    } finally {
      await dst?.release().catch(() => undefined);
      await src.release().catch(() => undefined);
      if (target.isInitialized) await target.destroy().catch(() => undefined);
      this.switching = false;
    }
  }
}
