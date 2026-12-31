import { DbSwitchService } from './db-switch.service';
import { ShutdownService } from '../../common/services/shutdown.service';
import { BANNER_LEAD_MS } from '../../config/db-switch';

describe('DbSwitchService status and switch guards', () => {
  const ENV = ['DATABASE_TYPE', 'SUPABASE_DB_URL', 'RENDER_DB_EXPIRES_AT', 'DB_SWITCH_ACTIVE', 'DB_SWITCH_REASON'];
  const saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]));
  const expires = new Date('2027-01-31T00:00:00Z');
  const make = () =>
    new DbSwitchService({} as never, {} as never, { shutdown: jest.fn() } as unknown as ShutdownService);

  const configure = () => {
    process.env.DATABASE_TYPE = 'postgres';
    process.env.SUPABASE_DB_URL = 'postgresql://u:p@db.example.test:5432/postgres';
    process.env.RENDER_DB_EXPIRES_AT = expires.toISOString();
  };
  afterEach(() => {
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('is off, with no banner, when the switch is not configured, and refuses to switch', async () => {
    for (const k of ENV) delete process.env[k];
    const svc = make();
    expect(svc.status()).toMatchObject({ enabled: false, active: 'render', showBanner: false, expiresAt: null });
    await expect(svc.switchNow()).rejects.toThrow('not configured');
  });

  it('shows the banner only from its lead time before expiry, and only while still on Render', () => {
    configure();
    const svc = make();
    const bannerAt = new Date(expires.getTime() - BANNER_LEAD_MS);
    expect(svc.status(new Date(bannerAt.getTime() - 1)).showBanner).toBe(false);
    expect(svc.status(bannerAt)).toMatchObject({ enabled: true, showBanner: true, expiresAt: expires.toISOString() });
    process.env.DB_SWITCH_ACTIVE = 'supabase';
    process.env.DB_SWITCH_REASON = 'expired';
    expect(make().status(bannerAt)).toMatchObject({ active: 'supabase', reason: 'expired', showBanner: false });
  });

  it('does not switch again once running on Supabase', async () => {
    configure();
    process.env.DB_SWITCH_ACTIVE = 'supabase';
    await expect(make().switchNow()).rejects.toThrow('Already running on Supabase');
  });
});
