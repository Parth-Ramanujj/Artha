import { BadRequestException } from '@nestjs/common';
import { decryptSecret, encryptSecret } from './google-token-crypto';
import { GoogleWorkspaceService } from './google-workspace.service';
import { Integration, IntegrationStatus, IntegrationType } from '../entities/integration.entity';

const env = { ...process.env };

describe('Google Workspace sign-in', () => {
  beforeEach(() => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'test-key-for-unit-tests';
    process.env.GOOGLE_OAUTH_CLIENT_ID = 'client-id.apps.googleusercontent.com';
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'client-secret';
    process.env.GOOGLE_OAUTH_REDIRECT_URI = 'https://example.test/api/google/oauth/callback';
  });

  afterEach(() => {
    process.env = { ...env };
  });

  const service = () => new GoogleWorkspaceService({} as never);

  it('encrypts a refresh token and reads it back, and never stores it in plain text', () => {
    const secret = '1//refresh-token-value';
    const stored = encryptSecret(secret);
    expect(stored).not.toContain(secret);
    expect(decryptSecret(stored)).toBe(secret);
  });

  it('refuses to store a token when no encryption key is set', () => {
    delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
    expect(() => encryptSecret('x')).toThrow('GOOGLE_TOKEN_ENCRYPTION_KEY is not set');
  });

  it('builds a consent URL with the chosen services, offline access and the state value', () => {
    const { url } = service().startAuth('biz-1', { services: ['sheets'] });
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(u.searchParams.get('access_type')).toBe('offline');
    expect(u.searchParams.get('prompt')).toBe('consent');
    expect(u.searchParams.get('redirect_uri')).toBe('https://example.test/api/google/oauth/callback');
    const scopes = (u.searchParams.get('scope') ?? '').split(' ');
    expect(scopes).toEqual(expect.arrayContaining(['openid', 'email', 'https://www.googleapis.com/auth/spreadsheets']));
    expect(scopes).not.toContain('https://www.googleapis.com/auth/gmail.send');
    expect(scopes).not.toContain('https://www.googleapis.com/auth/calendar.events');
    expect(u.searchParams.get('state')).toMatch(/^[\w-]{20,}$/);
  });

  it('connects exactly one known service per integration', () => {
    expect(() => service().startAuth('biz-1', { services: [] })).toThrow(BadRequestException);
    expect(() => service().startAuth('biz-1', { services: ['gmail', 'sheets'] })).toThrow(
      'Connect one Google service at a time',
    );
    expect(() => service().startAuth('biz-1', { services: ['nonsense'] })).toThrow(
      'Connect one Google service at a time',
    );
  });

  it('says what to set when the OAuth client is not configured', () => {
    delete process.env.GOOGLE_OAUTH_CLIENT_ID;
    expect(() => service().startAuth('biz-1', { services: ['gmail'] })).toThrow('GOOGLE_OAUTH_CLIENT_ID');
  });

  it('rejects a callback whose state was never issued or has expired', async () => {
    await expect(service().completeAuth('code', 'made-up-state')).rejects.toBeInstanceOf(BadRequestException);
  });

  // A 401 would make the dashboard think its own API key is bad and log the user out.
  it('reports an expired or revoked Google sign-in as 400, never 401', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }));
    const integration = {
      id: 'int-expired',
      config: { refreshToken: encryptSecret('1//r'), services: ['youtube'] },
    } as unknown as Integration;
    try {
      const err = (await service()
        .accessToken(integration)
        .catch((e: unknown) => e)) as BadRequestException;
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getStatus()).toBe(400);
      expect(err.message).toContain('Reconnect it in Integrations');
    } finally {
      fetchMock.mockRestore();
    }
  });

  // Google gives new projects a tiny Business Profile quota, so a page reload must not call it again.
  it('reuses Business Profile accounts for a few minutes and explains a 429', async () => {
    const svc = service();
    jest.spyOn(svc, 'accessToken').mockResolvedValue('tok');
    const integration = {
      id: 'int-gbp',
      config: { services: ['business'], refreshToken: 'x' },
    } as unknown as Integration;
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ accounts: [{ name: 'accounts/1', accountName: 'Shop' }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), { status: 429 }));
    try {
      expect(await svc.gbpAccounts(integration)).toHaveLength(1);
      expect(await svc.gbpAccounts(integration)).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await expect(svc.gbpLocations(integration, 'accounts/1')).rejects.toThrow('request more quota');
      // Connected again with another Google login: the list of the first one must not show.
      integration.config = { ...integration.config, accountEmail: 'other@example.com' };
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ accounts: [] })));
      expect(await svc.gbpAccounts(integration)).toEqual([]);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('checks the stored connection before any Google call', () => {
    const notConnected = { id: 'i1', type: IntegrationType.GOOGLE_GMAIL, config: {} } as unknown as Integration;
    expect(() => service().readConfig(notConnected)).toThrow('not connected yet');
    const onlyGmail = {
      id: 'i2',
      type: IntegrationType.GOOGLE_GMAIL,
      config: { services: ['gmail'], refreshToken: encryptSecret('r'), accountEmail: 'a@b.c', grantedScopes: [] },
    } as unknown as Integration;
    expect(service().readConfig(onlyGmail).services).toEqual(['gmail']);
  });
});

describe('where Google sends the user back', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { returnOriginFor } = require('./google.controller') as typeof import('./google.controller');
  const withOrigin = (origin?: string) => ({ headers: origin ? { origin } : {} }) as never;

  beforeEach(() => {
    process.env.DASHBOARD_URL = 'https://app.example.com';
  });

  it('returns to the localhost dashboard the sign-in started from', () => {
    expect(returnOriginFor(withOrigin('http://localhost:2886'))).toBe('http://localhost:2886');
    expect(returnOriginFor(withOrigin('http://127.0.0.1:2785'))).toBe('http://127.0.0.1:2785');
  });

  it('returns to the configured production dashboard', () => {
    expect(returnOriginFor(withOrigin('https://app.example.com'))).toBe('https://app.example.com');
  });

  it('never sends the user to a foreign origin', () => {
    expect(returnOriginFor(withOrigin('https://evil.example.net'))).toBe('https://app.example.com');
    expect(returnOriginFor(withOrigin('not a url'))).toBe('https://app.example.com');
  });

  it('falls back to DASHBOARD_URL when no origin header is sent', () => {
    expect(returnOriginFor(withOrigin())).toBe('https://app.example.com');
  });
});

// A .env copied to Render still says localhost; Google must not send the user to their own PC.
describe('Google sign-in on a public host with a localhost env', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { returnOriginFor, dashboardBaseFor } = require('./google.controller') as typeof import('./google.controller');
  const onRender = (origin?: string) =>
    ({
      headers: { host: 'artha.onrender.com', 'x-forwarded-proto': 'https', ...(origin ? { origin } : {}) },
      protocol: 'http',
    }) as never;

  beforeEach(() => {
    process.env.GOOGLE_OAUTH_CLIENT_ID = 'client-id.apps.googleusercontent.com';
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'client-secret';
    process.env.GOOGLE_OAUTH_REDIRECT_URI = 'http://localhost:2785/api/google/oauth/callback';
    process.env.DASHBOARD_URL = 'http://localhost:2785';
  });

  afterEach(() => {
    process.env = { ...env };
  });

  it('sends Google back to the public host, not localhost', () => {
    const { url } = new GoogleWorkspaceService({} as never).startAuth(
      'biz-1',
      { services: ['sheets'] },
      '',
      'https://artha.onrender.com',
    );
    expect(new URL(url).searchParams.get('redirect_uri')).toBe('https://artha.onrender.com/api/google/oauth/callback');
  });

  it('keeps the localhost callback when the server really is local', () => {
    const { url } = new GoogleWorkspaceService({} as never).startAuth(
      'biz-1',
      { services: ['sheets'] },
      '',
      'http://localhost:2785',
    );
    expect(new URL(url).searchParams.get('redirect_uri')).toBe('http://localhost:2785/api/google/oauth/callback');
  });

  it('returns the user to the public dashboard', () => {
    expect(dashboardBaseFor(onRender())).toBe('https://artha.onrender.com');
    expect(returnOriginFor(onRender('https://artha.onrender.com'))).toBe('https://artha.onrender.com');
    expect(returnOriginFor(onRender('https://evil.example.net'))).toBe('https://artha.onrender.com');
  });
});

describe('Google Workspace P2/P3 hardening (INT-01, INT-02, SEC-03, SEC-07)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { serverOriginFor } = require('./google.controller') as typeof import('./google.controller');

  beforeEach(() => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'test-key-for-unit-tests';
    process.env.GOOGLE_OAUTH_CLIENT_ID = 'client-id.apps.googleusercontent.com';
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'client-secret';
    process.env.GOOGLE_OAUTH_REDIRECT_URI = 'https://example.test/api/google/oauth/callback';
  });

  afterEach(() => {
    process.env = { ...env };
  });

  it('omits include_granted_scopes and binds state to the starter browser token (INT-02, SEC-03)', () => {
    const svc = new GoogleWorkspaceService({} as never);
    const { url, state, browserToken } = svc.startAuth('biz-1', { services: ['gmail'] });
    expect(new URL(url).searchParams.get('include_granted_scopes')).toBeNull();
    expect(() => svc.verifyCallbackBrowser(state, undefined)).toThrow('same browser');
    // Failed verification invalidates the state so even a replay fails on subsequent attempts.
    const second = svc.startAuth('biz-1', { services: ['gmail'] });
    expect(() => svc.verifyCallbackBrowser(second.state, 'wrong-token')).toThrow('same browser');
    const third = svc.startAuth('biz-1', { services: ['gmail'] });
    expect(() => svc.verifyCallbackBrowser(third.state, third.browserToken)).not.toThrow();
    expect(browserToken).toMatch(/^[\w-]{20,}$/);
  });

  it('rejects completeAuth when the granted scopes omit the required service scope (INT-01)', async () => {
    const svc = new GoogleWorkspaceService({} as never);
    const { state } = svc.startAuth('biz-1', { services: ['calendar'] });
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ refresh_token: '1//rt', access_token: 'ya29', scope: 'openid email' }),
    } as Response);
    try {
      await expect(svc.completeAuth('auth-code', state)).rejects.toThrow(
        'did not grant permission for Google Calendar',
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('persists ERROR status and lastError when verify refresh fails, and blocks paused integrations (INT-01, INT-02)', async () => {
    const save = jest.fn((v: unknown) => Promise.resolve(v));
    const svc = new GoogleWorkspaceService({ save } as never);
    const intg = {
      id: 'g1',
      businessId: 'biz-1',
      type: IntegrationType.GOOGLE_GMAIL,
      enabled: true,
      status: IntegrationStatus.CONNECTED,
      lastError: null as string | null,
      config: {
        services: ['gmail'],
        accountEmail: 'a@example.com',
        grantedScopes: ['https://www.googleapis.com/auth/gmail.send'],
        refreshToken: encryptSecret('1//bad'),
      },
    } as unknown as Integration;

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: false,
      json: () => Promise.resolve({ error_description: 'Token has been revoked.' }),
    } as Response);
    try {
      const res = await svc.verify(intg);
      expect(res).toEqual({ success: false, message: 'Google connection failed: Token has been revoked.' });
      expect(intg.status).toBe(IntegrationStatus.ERROR);
      expect(intg.lastError).toBe('Token has been revoked.');
      expect(save).toHaveBeenCalledWith(intg);
    } finally {
      fetchSpy.mockRestore();
    }

    intg.enabled = false;
    await expect(svc.gmailSend(intg, { to: 'u@example.com', subject: 'Hi', text: 'Test' })).rejects.toThrow('paused');
  });

  it('ignores untrusted X-Forwarded-Host headers when TRUSTED_PROXIES is unset (SEC-07)', () => {
    delete process.env.TRUSTED_PROXIES;
    const spoofed = {
      headers: { host: 'api.example.com', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' },
      protocol: 'https',
    } as never;
    expect(serverOriginFor(spoofed)).toBe('https://api.example.com');

    process.env.TRUSTED_PROXIES = '127.0.0.1';
    expect(serverOriginFor(spoofed)).toBe('https://evil.example');
  });
});
