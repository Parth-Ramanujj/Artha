import { DataSource } from 'typeorm';
import { databaseCa, supabaseSsl } from './database-tls';

/**
 * Render free Postgres → Supabase switch-over.
 *
 * Opt-in: does nothing unless DATABASE_TYPE=postgres, SUPABASE_DB_URL and RENDER_DB_EXPIRES_AT are set.
 * The "switched" flag lives as a marker table INSIDE Supabase, because ./data is wiped on every Render
 * restart and Render env vars cannot be changed from inside the app.
 */
export const DB_SWITCH_MARKER_TABLE = 'artha_db_switch';
export const AUTO_SWITCH_LEAD_MS = 5 * 60 * 60 * 1000; // auto-switch 5h before expiry
export const BANNER_LEAD_MS = 24 * 60 * 60 * 1000; // banner from day 29
/** Render down this long (recorded in Supabase, so it survives restarts) → fail over even before the expiry date. */
export const RENDER_DOWN_GRACE_MS = 30 * 60 * 1000;
const DOWN_TABLE = 'artha_render_down';

/** Render's reply for a suspended or expired database: it is not coming back, so no grace window. */
const RENDER_GONE = /service temporarily unavailable/i;

/**
 * Fail over once past the auto-switch time, once Render has been unreachable for the grace window, or
 * at once when Render says the database is suspended. (A failed deploy is not retried, so waiting out
 * the grace window by crash-restarting would leave the old instance stuck on the dead database.)
 */
export function shouldFallBack(now: Date, autoSwitchAt: Date, downSince: Date, renderError = ''): boolean {
  return (
    now >= autoSwitchAt || now.getTime() - downSince.getTime() >= RENDER_DOWN_GRACE_MS || RENDER_GONE.test(renderError)
  );
}

export interface PgTarget {
  host: string;
  port: number;
  username: string;
  password: string;
  database: string;
}

export function parsePgUrl(url: string): PgTarget {
  const u = new URL(url);
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') {
    throw new Error('SUPABASE_DB_URL must be a postgres:// connection string');
  }
  return {
    host: u.hostname,
    port: Number(u.port || 5432),
    username: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, '') || 'postgres',
  };
}

export interface DbSwitchConfig {
  supabase: PgTarget;
  expiresAt: Date;
  autoSwitchAt: Date;
  bannerAt: Date;
}

/** null when the feature is not configured. Throws on a malformed value so a typo fails loudly. */
export function readDbSwitchConfig(env: NodeJS.ProcessEnv = process.env): DbSwitchConfig | null {
  if (env.DATABASE_TYPE !== 'postgres' || !env.SUPABASE_DB_URL || !env.RENDER_DB_EXPIRES_AT) return null;
  const expiresAt = new Date(env.RENDER_DB_EXPIRES_AT);
  if (Number.isNaN(expiresAt.getTime())) throw new Error('RENDER_DB_EXPIRES_AT is not a valid date');
  return {
    supabase: parsePgUrl(env.SUPABASE_DB_URL),
    expiresAt,
    autoSwitchAt: new Date(expiresAt.getTime() - AUTO_SWITCH_LEAD_MS),
    bannerAt: new Date(expiresAt.getTime() - BANNER_LEAD_MS),
  };
}

/** Parents before children so FK inserts never fail. Self-references are ignored. */
export function orderTablesByForeignKeys(tables: string[], edges: Array<{ child: string; parent: string }>): string[] {
  const set = new Set(tables);
  const parents = new Map<string, Set<string>>(tables.map(t => [t, new Set<string>()]));
  for (const { child, parent } of edges) {
    if (child !== parent && set.has(child) && set.has(parent)) parents.get(child)!.add(parent);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (t: string, path: Set<string>) => {
    if (seen.has(t) || path.has(t)) return; // a cycle just falls back to discovery order
    path.add(t);
    for (const p of parents.get(t)!) visit(p, path);
    path.delete(t);
    seen.add(t);
    out.push(t);
  };
  for (const t of tables) visit(t, new Set());
  return out;
}

function sslOption(env: NodeJS.ProcessEnv): false | { rejectUnauthorized: boolean } {
  return env.DATABASE_SSL === 'true' ? { rejectUnauthorized: env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' } : false;
}

type PgOpts = PgTarget & { ssl: false | { rejectUnauthorized: boolean; ca?: string } };

/** Runs `sqls` in order on a throwaway connection; returns the last result, or the error if anything failed. */
async function run(opts: PgOpts, sqls: string[]): Promise<unknown[] | Error> {
  const ds = new DataSource({ type: 'postgres', ...opts, connectTimeoutMS: 8000, extra: { max: 1 } });
  try {
    await ds.initialize();
    let last: unknown[] = [];
    for (const sql of sqls) last = await ds.query<unknown[]>(sql);
    return last;
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  } finally {
    if (ds.isInitialized) await ds.destroy().catch(() => undefined);
  }
}

async function probe(opts: PgOpts, sql?: string): Promise<boolean> {
  const rows = await run(opts, [sql ?? 'SELECT 1']);
  return Array.isArray(rows) && rows.length > 0;
}

/** Records (once) when Render was first seen down; returns that time, or null if Supabase is unreachable. */
async function noteRenderDown(supa: PgOpts, now: Date): Promise<Date | null> {
  const rows = (await run(supa, [
    `CREATE TABLE IF NOT EXISTS ${DOWN_TABLE} (id int PRIMARY KEY, since timestamptz NOT NULL)`,
    `INSERT INTO ${DOWN_TABLE} (id, since) VALUES (1, '${now.toISOString()}') ON CONFLICT (id) DO NOTHING`,
    `SELECT since FROM ${DOWN_TABLE} WHERE id = 1`,
  ])) as { since: Date | string }[] | Error;
  return Array.isArray(rows) && rows[0] ? new Date(rows[0].since) : null;
}

function pointEnvAtSupabase(env: NodeJS.ProcessEnv, s: PgTarget): void {
  // Supabase's certificate is not in Node's default store: checked only against DATABASE_SSL_CA (SEC-08).
  env.DATABASE_HOST = s.host;
  env.DATABASE_PORT = String(s.port);
  env.DATABASE_USERNAME = s.username;
  env.DATABASE_PASSWORD = s.password;
  env.DATABASE_NAME = s.database;
  env.DATABASE_SSL = 'true';
  env.DATABASE_SSL_REJECT_UNAUTHORIZED = databaseCa(env) ? 'true' : 'false';
  // Supabase free pooler allows few clients.
  env.DATABASE_POOL_SIZE = String(Math.min(Number(env.DATABASE_POOL_SIZE || 10), 5));
}

/**
 * Runs once at boot, BEFORE Nest reads config: rewrites DATABASE_* to Supabase when
 *  - the switch already happened (marker table present in Supabase), or
 *  - Render is unreachable AND (we are past the auto-switch time, or Render has been down 30 min —
 *    covers an expiry date that is wrong or a DB Render dropped early).
 * A shorter outage before the auto-switch time is NOT failed over: an empty Supabase would split data.
 * Sets DB_SWITCH_ACTIVE / DB_SWITCH_REASON for the status endpoint.
 */
export async function resolveActiveDatabase(
  log: { log: (m: string) => void; warn: (m: string) => void },
  env: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): Promise<void> {
  const cfg = readDbSwitchConfig(env);
  if (!cfg) return;
  env.DB_SWITCH_ACTIVE = 'render';
  env.DB_SWITCH_REASON = 'primary';

  const supa = { ...cfg.supabase, ssl: supabaseSsl(env) };
  if (!supa.ssl.ca) {
    log.warn(
      "Database: Supabase's certificate is not checked. Set DATABASE_SSL_CA to its CA file (from the Supabase database settings) to check it.",
    );
  }
  if (await probe(supa, `SELECT 1 FROM ${DB_SWITCH_MARKER_TABLE} LIMIT 1`)) {
    pointEnvAtSupabase(env, cfg.supabase);
    env.DB_SWITCH_ACTIVE = 'supabase';
    env.DB_SWITCH_REASON = 'switched';
    log.log('Database: using Supabase (switch completed earlier)');
    return;
  }

  const render = {
    host: env.DATABASE_HOST || 'localhost',
    port: Number(env.DATABASE_PORT || 5432),
    username: env.DATABASE_USERNAME || '',
    password: env.DATABASE_PASSWORD || '',
    database: env.DATABASE_NAME || 'openwa',
    ssl: sslOption(env),
  };
  let renderResult = await run(render, ['SELECT 1']);
  if (renderResult instanceof Error) renderResult = await run(render, ['SELECT 1']);
  if (!(renderResult instanceof Error)) {
    void run(supa, [`DELETE FROM ${DOWN_TABLE}`]); // Render is back: restart the outage clock (best-effort)
    return;
  }

  const downSince = await noteRenderDown(supa, now);
  if (!downSince) {
    log.warn('Database: Render unreachable and Supabase unreachable too — staying on Render config');
    return;
  }
  if (!shouldFallBack(now, cfg.autoSwitchAt, downSince, renderResult.message)) {
    log.warn(
      `Database: Render unreachable since ${downSince.toISOString()} — switching to Supabase once it has been down 30 min`,
    );
    return;
  }
  // Pin the switch so a later Render comeback can't split data between the two databases.
  await run(supa, [
    `CREATE TABLE IF NOT EXISTS ${DB_SWITCH_MARKER_TABLE} (id int PRIMARY KEY, switched_at timestamptz NOT NULL DEFAULT now())`,
    `INSERT INTO ${DB_SWITCH_MARKER_TABLE} (id) VALUES (1) ON CONFLICT (id) DO NOTHING`,
  ]);
  pointEnvAtSupabase(env, cfg.supabase);
  env.DB_SWITCH_ACTIVE = 'supabase';
  env.DB_SWITCH_REASON = 'fallback';
  log.warn('Database: Render unreachable after its expiry window — FALLING BACK to Supabase');
}
