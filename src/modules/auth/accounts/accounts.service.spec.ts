import { DataSource } from 'typeorm';
import { AuthService } from '../auth.service';
import { ApiKeyUsageTracker } from '../api-key-usage-tracker.service';
import { ApiKey, ApiKeyRole } from '../entities/api-key.entity';
import { UserAccount } from '../entities/user-account.entity';
import { FEATURE_IDS } from '../features';
import { AccountsService, MAX_FAILED_LOGINS } from './accounts.service';

describe('AccountsService (login accounts made by the super admin)', () => {
  let ds: DataSource;
  let auth: AuthService;
  let service: AccountsService;
  const audit = { logInfo: jest.fn(), logWarn: jest.fn() };
  const evict = jest.fn();
  const business = { id: '7c0d3a2e-2b7f-4a35-9b1d-2f2f1f9b0a11', isActive: true };
  const businesses = {
    exists: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve(where.id === business.id)),
    findOne: jest.fn(({ where }: { where: { id: string } }) =>
      Promise.resolve(where.id === business.id ? { ...business } : null),
    ),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    business.isActive = true;
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [ApiKey, UserAccount],
      synchronize: true,
    });
    await ds.initialize();
    const keys = ds.getRepository(ApiKey);
    auth = new AuthService(keys, businesses as never, { find: jest.fn() } as never, new ApiKeyUsageTracker(keys), {
      get: () => ({ evictApiKey: evict }),
    } as never);
    service = new AccountsService(ds.getRepository(UserAccount), businesses as never, auth, audit as never);
  });
  afterEach(() => ds.destroy());

  const customer = (over: Record<string, unknown> = {}) =>
    service.create({
      loginId: 'ramesh.patel',
      name: 'Ramesh',
      password: 'long enough password',
      businessId: business.id,
      ...over,
    });

  it('creates a business account that logs in to a strict, short-lived key of that business', async () => {
    const account = await customer();
    expect(account).not.toHaveProperty('passwordHash');
    expect(account).toMatchObject({ role: ApiKeyRole.OPERATOR, allowedFeatures: FEATURE_IDS });

    const login = await service.login('ramesh.patel', 'long enough password', '1.2.3.4');
    const key = await auth.validateApiKey(login.apiKey);
    expect(key).toMatchObject({ businessId: business.id, role: ApiKeyRole.OPERATOR, accountId: account.id });
    expect(key.allowedFeatures).toEqual(FEATURE_IDS);
    const hours = (login.expiresAt.getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(11.9);
    expect(hours).toBeLessThanOrEqual(12);
    // Login sessions do not show up as API keys.
    expect(await auth.findAll()).toEqual([]);
  });

  it('gives the same answer for a wrong login ID and a wrong password', async () => {
    await customer();
    await expect(service.login('nobody', 'long enough password')).rejects.toThrow('Wrong login ID or password');
    await expect(service.login('ramesh.patel', 'wrong password!!')).rejects.toThrow('Wrong login ID or password');
    expect(audit.logWarn).toHaveBeenCalledTimes(2);
  });

  it('locks the account after too many wrong passwords, and an admin reset unlocks it', async () => {
    const account = await customer();
    for (let i = 0; i < MAX_FAILED_LOGINS; i++)
      await service.login('ramesh.patel', 'wrong password!!').catch(() => null);
    await expect(service.login('ramesh.patel', 'long enough password')).rejects.toThrow(/Too many wrong passwords/);
    await service.setPassword(account.id, 'a brand new password');
    await expect(service.login('ramesh.patel', 'long enough password')).rejects.toThrow('Wrong login ID or password');
    await expect(service.login('ramesh.patel', 'a brand new password')).resolves.toHaveProperty('apiKey');
  });

  it('logs the person out everywhere when disabled, re-roled or deleted, but not when renamed', async () => {
    const account = await customer();
    const first = await service.login('ramesh.patel', 'long enough password');
    await service.update(account.id, { name: 'Ramesh P' });
    await expect(auth.validateApiKey(first.apiKey)).resolves.toBeDefined();

    await service.update(account.id, { role: ApiKeyRole.VIEWER });
    await expect(auth.validateApiKey(first.apiKey)).rejects.toThrow('Invalid API key');
    expect(evict).toHaveBeenCalled();
    const second = await service.login('ramesh.patel', 'long enough password');
    expect((await auth.validateApiKey(second.apiKey)).role).toBe(ApiKeyRole.VIEWER);

    await service.update(account.id, { isActive: false });
    await expect(auth.validateApiKey(second.apiKey)).rejects.toThrow('Invalid API key');
    await expect(service.login('ramesh.patel', 'long enough password')).rejects.toThrow('Wrong login ID or password');

    await service.remove(account.id);
    expect(await service.list()).toEqual([]);
  });

  it('changes its own password, keeping this session and ending the others', async () => {
    await customer();
    const here = await service.login('ramesh.patel', 'long enough password');
    const there = await service.login('ramesh.patel', 'long enough password');
    const key = await auth.validateApiKey(here.apiKey);
    await expect(service.changeOwnPassword(key, 'wrong current pw', 'new password 123')).rejects.toThrow(/current/);
    await service.changeOwnPassword(key, 'long enough password', 'new password 123');
    await expect(auth.validateApiKey(here.apiKey)).resolves.toBeDefined();
    await expect(auth.validateApiKey(there.apiKey)).rejects.toThrow('Invalid API key');
    await service.logout(key);
    await expect(auth.validateApiKey(here.apiKey)).rejects.toThrow('Invalid API key');
  });

  it('keeps at most 10 sessions per account', async () => {
    await customer();
    const logins = [];
    for (let i = 0; i < 11; i++) logins.push(await service.login('ramesh.patel', 'long enough password'));
    expect(await ds.getRepository(ApiKey).count()).toBe(10);
    await expect(auth.validateApiKey(logins[0].apiKey)).rejects.toThrow('Invalid API key');
  });

  it('refuses admin for a business, an unknown business, a taken login ID and the login ID as password', async () => {
    await expect(customer({ role: ApiKeyRole.ADMIN })).rejects.toThrow(/cannot have the admin role/);
    await expect(customer({ businessId: '00000000-0000-4000-8000-000000000000' })).rejects.toThrow(
      'Business not found',
    );
    await expect(customer({ password: 'Ramesh.Patel' })).rejects.toThrow(/must not be the login ID/);
    await customer();
    await expect(customer({ name: 'Other' })).rejects.toThrow('already taken');
  });

  it('lets a platform account be admin, with every feature and no business', async () => {
    await service.create({ loginId: 'ops', name: 'Ops', password: 'platform password', role: ApiKeyRole.ADMIN });
    const login = await service.login('ops', 'platform password');
    expect(await auth.validateApiKey(login.apiKey)).toMatchObject({
      role: ApiKeyRole.ADMIN,
      businessId: null,
      allowedFeatures: null,
    });
  });

  it('does not log in to a deactivated business', async () => {
    await customer();
    business.isActive = false;
    await expect(service.login('ramesh.patel', 'long enough password')).rejects.toThrow('Business is deactivated');
  });
});
