import {
  orderTablesByForeignKeys,
  parsePgUrl,
  readDbSwitchConfig,
  resolveActiveDatabase,
  shouldFallBack,
} from './db-switch';

describe('db-switch helpers', () => {
  it('parses a Supabase pooler URL with an encoded password', () => {
    expect(parsePgUrl('postgresql://postgres.abc:p%40ss@aws-0-ap-south-1.pooler.supabase.com:5432/postgres')).toEqual({
      host: 'aws-0-ap-south-1.pooler.supabase.com',
      port: 5432,
      username: 'postgres.abc',
      password: 'p@ss',
      database: 'postgres',
    });
  });

  it('is off unless postgres + both env vars are set, and computes 5h / 24h leads', () => {
    expect(readDbSwitchConfig({ DATABASE_TYPE: 'sqlite' })).toBeNull();
    const cfg = readDbSwitchConfig({
      DATABASE_TYPE: 'postgres',
      SUPABASE_DB_URL: 'postgres://u:p@h:5432/db',
      RENDER_DB_EXPIRES_AT: '2026-12-30T12:00:00Z',
    })!;
    expect(cfg.autoSwitchAt.toISOString()).toBe('2026-12-30T07:00:00.000Z');
    expect(cfg.bannerAt.toISOString()).toBe('2026-12-29T12:00:00.000Z');
    expect(() =>
      readDbSwitchConfig({
        DATABASE_TYPE: 'postgres',
        SUPABASE_DB_URL: 'postgres://h/db',
        RENDER_DB_EXPIRES_AT: 'nope',
      }),
    ).toThrow();
  });

  it('orders parents before children and survives self-references', () => {
    const order = orderTablesByForeignKeys(
      ['templates', 'webhooks', 'sessions', 'business_memberships', 'businesses'],
      [
        { child: 'templates', parent: 'sessions' },
        { child: 'webhooks', parent: 'sessions' },
        { child: 'business_memberships', parent: 'businesses' },
        { child: 'sessions', parent: 'sessions' },
      ],
    );
    expect(order).toHaveLength(5);
    expect(order.indexOf('sessions')).toBeLessThan(order.indexOf('templates'));
    expect(order.indexOf('sessions')).toBeLessThan(order.indexOf('webhooks'));
    expect(order.indexOf('businesses')).toBeLessThan(order.indexOf('business_memberships'));
  });

  it('does nothing at boot when not configured', async () => {
    const env: NodeJS.ProcessEnv = { DATABASE_TYPE: 'sqlite' };
    await resolveActiveDatabase({ log: jest.fn(), warn: jest.fn() }, env);
    expect(env.DB_SWITCH_ACTIVE).toBeUndefined();
  });

  it('fails over past the auto-switch time, or after Render has been down 30 min', () => {
    const autoSwitchAt = new Date('2026-12-30T00:00:00Z');
    const now = new Date('2026-12-09T09:00:00Z');
    const minsAgo = (m: number) => new Date(now.getTime() - m * 60_000);
    expect(shouldFallBack(now, autoSwitchAt, minsAgo(5))).toBe(false); // short outage, date not reached
    expect(shouldFallBack(now, autoSwitchAt, minsAgo(30))).toBe(true); // wrong/late expiry date
    expect(shouldFallBack(new Date('2026-12-30T01:00:00Z'), autoSwitchAt, new Date('2026-12-30T01:00:00Z'))).toBe(true);
    // Render's reply for a suspended/expired DB: no grace window (a failed deploy is never retried).
    expect(shouldFallBack(now, autoSwitchAt, minsAgo(0), 'service temporarily unavailable')).toBe(true);
    expect(shouldFallBack(now, autoSwitchAt, minsAgo(0), 'connect ECONNREFUSED')).toBe(false);
  });
});
