import { DataSource } from 'typeorm';
import { SellerAlert } from '../entities/seller-alert.entity';
import { SellerConnection, SellerSyncState } from '../entities/seller-connection.entity';
import { SellerCall, SellerJob } from '../entities/seller-job.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerProduct } from '../entities/seller-product.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { SellerAlertsService } from '../insights/seller-alerts.service';
import { SEED_PLATFORMS } from '../seller-platforms';
import { SellerConnectionsService } from './seller-connections.service';
import { SellerHttpService } from './seller-http.service';
import { SellerJobsService } from './seller-jobs.service';

const REDIRECT = (id: string) => `https://artha.example/api/seller-callback/${id}`;
const AMAZON = {
  platformId: 'amazon-in',
  adapter: 'amazon',
  label: 'My Amazon shop',
  config: { sellerId: 'A1SELLER', clientId: 'client-1' },
  secrets: { clientSecret: 'very-secret-value', refreshToken: 'Atzr|refresh-secret' },
};
const PRACTICE = { platformId: 'flipkart', adapter: 'sandbox', label: 'Practice' };

describe('SellerConnectionsService', () => {
  let ds: DataSource;
  let service: SellerConnectionsService;
  let jobs: SellerJobsService;
  let logInfo: jest.Mock;
  let fetchMock: jest.SpyInstance;
  /** What the marketplace answers, by a part of the address. */
  let answers: Record<string, { status?: number; body: unknown }>;

  const sentTo = (part: string) =>
    (fetchMock.mock.calls as [URL, RequestInit][]).filter(([url]) => url.href.includes(part));
  const inDatabase = async (): Promise<string> => JSON.stringify(await ds.query('SELECT * FROM seller_connections'));

  beforeEach(async () => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'test-key-for-unit-tests';
    process.env.SELLER_HUB_ADAPTERS = 'amazon, Etsy';
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        SellerAlert,
        SellerCall,
        SellerConnection,
        SellerJob,
        SellerPlatform,
        SellerProduct,
        SellerSku,
        SellerSyncState,
      ],
      synchronize: true,
    }).initialize();
    await ds.getRepository(SellerPlatform).insert(SEED_PLATFORMS);
    jobs = new SellerJobsService(ds.getRepository(SellerJob));
    logInfo = jest.fn();
    service = new SellerConnectionsService(
      ds.getRepository(SellerConnection),
      ds.getRepository(SellerSyncState),
      ds.getRepository(SellerCall),
      ds.getRepository(SellerPlatform),
      ds.getRepository(SellerSku),
      new SellerHttpService(ds.getRepository(SellerCall)),
      jobs,
      new SellerAlertsService(ds.getRepository(SellerAlert), { notify: jest.fn() } as never),
      { logInfo } as never,
    );
    answers = {
      'auth/o2/token': { body: { access_token: 'Atza|access-secret', expires_in: 3600 } },
      marketplaceParticipations: {
        body: { payload: [{ marketplace: { id: 'A21TJRUUN4KGV' }, participation: { isParticipating: true } }] },
      },
      'public/oauth/token': { body: { access_token: '77.access', refresh_token: '77.refresh-1', expires_in: 3600 } },
      'users/me': { body: { user_id: 77, shop_id: 555 } },
      'shops/555': { body: { currency_code: 'INR' } },
    };
    fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(url => {
      const found = Object.entries(answers).find(([part]) => (url as URL).href.includes(part))?.[1];
      return Promise.resolve(new Response(JSON.stringify(found?.body ?? {}), { status: found?.status ?? 200 }));
    });
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
    delete process.env.SELLER_HUB_ADAPTERS;
    await ds.destroy();
  });

  it('has only practice unless the server names more, and says which ones are not proven', () => {
    const on = () => service.adapters(REDIRECT).map(a => [a.id, a.unproven, a.loginRedirectUri]);
    expect(on()).toEqual([
      ['sandbox', false, null],
      ['amazon', true, null],
      ['etsy', true, REDIRECT('etsy')],
    ]);
    delete process.env.SELLER_HUB_ADAPTERS;
    expect(on()).toEqual([['sandbox', false, null]]);
  });

  it('keeps the keys encrypted and says only which ones there are, in answers, the change log and the call log', async () => {
    const made = await service.create('biz-a', AMAZON);
    expect(made).toMatchObject({
      status: 'ok',
      config: AMAZON.config,
      secretsSet: ['clientSecret', 'refreshToken'],
      needsLogin: false,
    });
    const seen = [made, await service.list('biz-a'), await service.callLog('biz-a', {}), logInfo.mock.calls];
    for (const text of [JSON.stringify(seen), await inDatabase()])
      expect(text).not.toMatch(/secret-value|\|refresh|\|access/);
    // and still works with them
    const [, init] = sentTo('auth/o2/token')[0];
    expect((init.body as URLSearchParams).get('client_secret')).toBe('very-secret-value');
  });

  it('refuses keys when the server cannot encrypt them; practice needs none', async () => {
    delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
    await expect(service.create('biz-a', AMAZON)).rejects.toThrow('GOOGLE_TOKEN_ENCRYPTION_KEY');
    expect(await service.list('biz-a')).toEqual([]);
    expect((await service.create('biz-a', PRACTICE)).status).toBe('ok');
  });

  it.each([
    [{ ...AMAZON, adapter: 'flipkart', platformId: 'flipkart' }, 'not switched on'],
    [{ ...AMAZON, platformId: 'flipkart' }, 'does not work for this marketplace'],
    [{ ...AMAZON, platformId: 'nowhere' }, 'Choose a marketplace'],
    [{ ...AMAZON, config: { clientId: 'x' } }, 'Enter this first: Seller ID'],
    [{ ...AMAZON, secrets: { clientSecret: 'x' } }, 'Enter this first: Refresh token'],
    [{ ...AMAZON, config: { ...AMAZON.config, host: 'evil.example' } }, 'does not have one of the fields'],
    [{ ...AMAZON, config: { ...AMAZON.config, sellerId: 5 } }, 'enter a text'],
    [{ ...AMAZON, secrets: { ...AMAZON.secrets, clientSecret: 'x'.repeat(4001) } }, 'at most 4000'],
    [{ ...PRACTICE, config: { fail: 'maybe' } }, 'choose one of the list'],
  ])('refuses wrong input %#', async (dto, message) => {
    await expect(service.create('biz-a', dto)).rejects.toThrow(message);
    expect(await service.list('biz-a')).toEqual([]);
  });

  it('has several accounts on one marketplace, and at most 20 in all', async () => {
    for (let i = 0; i < 20; i++) await service.create('biz-a', { ...PRACTICE, label: `Shop ${i}` });
    expect(new Set((await service.list('biz-a')).map(c => c.id)).size).toBe(20);
    await expect(service.create('biz-a', PRACTICE)).rejects.toThrow('20 connections');
  });

  it('shows what is wrong, says it once, and works again with new keys; what had stopped may go again', async () => {
    const { id } = await service.create('biz-a', AMAZON);
    answers['auth/o2/token'] = {
      status: 400,
      body: { error: 'invalid_client', error_description: 'bad very-secret-value' },
    };
    await service.update('biz-a', id, { secrets: { refreshToken: 'Atzr|wrong-token' } });
    const broken = await service.check('biz-a', id);
    expect(broken).toMatchObject({
      status: 'error',
      lastError: 'Amazon does not accept the keys or the login (400): bad •••',
    });
    expect(await ds.getRepository(SellerAlert).count()).toBe(1);

    await ds.getRepository(SellerJob).insert({
      ...{ businessId: 'biz-a', connectionId: id, type: 'push_stock', status: 'dead' },
      ...{ queuedKey: 'stopped:x', payload: {} as never, nextRunAt: new Date() },
    });
    answers['auth/o2/token'] = { body: { access_token: 'Atza|2', expires_in: 3600 } };
    const fixed = await service.update('biz-a', id, { secrets: { refreshToken: 'Atzr|right', clientSecret: '' } });
    expect(fixed).toMatchObject({ status: 'ok', lastError: null, secretsSet: ['clientSecret', 'refreshToken'] });
    expect(await ds.getRepository(SellerJob).findOneBy({ connectionId: id })).toMatchObject({
      status: 'cancelled',
      queuedKey: null,
    });
  });

  it('asks for an access token once while it is good, and again after it was refused', async () => {
    const { id } = await service.create('biz-a', AMAZON);
    await service.check('biz-a', id);
    expect(sentTo('auth/o2/token')).toHaveLength(1);
    answers.marketplaceParticipations = { status: 403, body: {} };
    await service.check('biz-a', id);
    await service.check('biz-a', id);
    expect(sentTo('auth/o2/token')).toHaveLength(2);
  });

  it('switched off: the waiting jobs are cancelled and it cannot be checked, until it is on again', async () => {
    const { id } = await service.create('biz-a', PRACTICE);
    await jobs.add(
      [{ businessId: 'biz-a', connectionId: id, type: 'push_stock', payload: { skuId: 's', qty: 1 } }],
      new Date(),
    );
    expect((await service.update('biz-a', id, { isOn: false, buffer: 3 })).status).toBe('off');
    expect((await jobs.list('biz-a', {})).items.map(j => j.status)).toEqual(['cancelled']);
    await expect(service.check('biz-a', id)).rejects.toThrow('Switch the connection on');
    expect(await service.working()).toEqual([]);
    expect(await service.update('biz-a', id, { isOn: true })).toMatchObject({ status: 'ok', buffer: 3 });
  });

  it('deletes a connection with its jobs, what it was sent, and its calls; never one of another business', async () => {
    const { id } = await service.create('biz-a', AMAZON);
    await jobs.add([{ businessId: 'biz-a', connectionId: id, type: 'pull_orders', payload: {} }], new Date());
    await ds.getRepository(SellerSyncState).insert({ businessId: 'biz-a', connectionId: id, skuId: 's', qty: 1 });
    for (const attempt of [
      () => service.remove('biz-b', id),
      () => service.update('biz-b', id, { buffer: 1 }),
      () => service.check('biz-b', id),
      () => service.startLogin('biz-b', id, REDIRECT, ''),
      () => service.oneToSync('biz-b', id),
    ])
      await expect(attempt()).rejects.toThrow('Connection not found');
    expect((await service.callLog('biz-b', { connectionId: id })).total).toBe(0);

    await service.remove('biz-a', id);
    for (const entity of [SellerConnection, SellerJob, SellerSyncState, SellerCall])
      expect(await ds.getRepository(entity).count()).toBe(0);
  });

  describe('the login at Etsy', () => {
    const ETSY = {
      platformId: 'etsy',
      adapter: 'etsy',
      label: 'My Etsy shop',
      config: { keystring: 'key-1' },
      secrets: { sharedSecret: 'shared-secret-1' },
    };
    const start = async () => {
      const { id } = await service.create('biz-a', ETSY);
      const { url, state } = await service.startLogin('biz-a', id, REDIRECT, 'https://app.example');
      return { id, state, asked: new URL(url).searchParams };
    };

    it('sends the seller to Etsy, keeps the verifier here, and works with what comes back', async () => {
      const { id, state, asked } = await start();
      expect(await service.list('biz-a')).toMatchObject([
        { status: 'new', needsLogin: true, secretsSet: ['sharedSecret'] },
      ]);
      expect(Object.fromEntries(asked)).toMatchObject({
        client_id: 'key-1',
        redirect_uri: REDIRECT('etsy'),
        state,
        code_challenge_method: 'S256',
      });
      expect(await service.finishLogin('etsy', 'code-1', state)).toEqual({ returnTo: 'https://app.example' });

      const form = Object.fromEntries(sentTo('public/oauth/token')[0][1].body as URLSearchParams);
      expect(form).toMatchObject({ grant_type: 'authorization_code', code: 'code-1', redirect_uri: REDIRECT('etsy') });
      const { createHash } = jest.requireActual<typeof import('node:crypto')>('node:crypto');
      expect(createHash('sha256').update(form.code_verifier).digest('base64url')).toBe(asked.get('code_challenge'));
      expect(await service.list('biz-a')).toMatchObject([{ id, status: 'ok', needsLogin: false }]);
      expect(await inDatabase()).not.toMatch(/77\.refresh|shared-secret/);

      // Every refresh gives a new token for the next one.
      answers['public/oauth/token'] = { body: { access_token: '77.b', refresh_token: '77.refresh-2', expires_in: 0 } };
      const realNow = Date.now.bind(Date);
      jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 2 * 60 * 60_000);
      await service.check('biz-a', id);
      await service.check('biz-a', id);
      const used = sentTo('public/oauth/token').map(([, i]) => (i.body as URLSearchParams).get('refresh_token'));
      expect(used.at(-1)).toBe('77.refresh-2');
    });

    it('takes an answer once, within 10 minutes, and only for a connection that is still there', async () => {
      const { id, state } = await start();
      await service.finishLogin('etsy', 'code-1', state);
      await expect(service.finishLogin('etsy', 'code-1', state)).rejects.toThrow('expired');
      await expect(service.finishLogin('etsy', 'code-1', 'made-up')).rejects.toThrow('expired');

      const again = await service.startLogin('biz-a', id, REDIRECT, '');
      const now = Date.now();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 11 * 60_000);
      await expect(service.finishLogin('etsy', 'code-1', again.state)).rejects.toThrow('expired');
      clock.mockRestore();

      const last = await service.startLogin('biz-a', id, REDIRECT, '');
      await service.remove('biz-a', id);
      await expect(service.finishLogin('etsy', 'code-1', last.state)).rejects.toThrow('Connection not found');
    });
  });
});
