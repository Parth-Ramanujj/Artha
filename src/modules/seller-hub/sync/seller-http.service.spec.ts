import { DataSource, Repository } from 'typeorm';
import { SellerCall } from '../entities/seller-job.entity';
import { AdapterError, type AdapterCall } from './adapter';
import { GAP_MS, KEEP_CALLS, SellerHttpService } from './seller-http.service';

const SHOP = { id: 'conn-a', businessId: 'biz-a' };
const CALL: AdapterCall = { method: 'GET', url: 'https://api.flipkart.net/sellers/v3/shipments' };

describe('SellerHttpService', () => {
  let ds: DataSource;
  let calls: Repository<SellerCall>;
  let http: SellerHttpService;
  let fetchMock: jest.SpyInstance;

  const answer = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers })),
    );
  const failure = async (call = CALL, hide: string[] = []) => {
    const error = await http.request(SHOP, call, hide).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(AdapterError);
    return error as AdapterError;
  };

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SellerCall],
      synchronize: true,
    }).initialize();
    calls = ds.getRepository(SellerCall);
    http = new SellerHttpService(calls);
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await ds.destroy();
  });

  it('logs each call without its query, headers and body', async () => {
    answer(200, { ok: 1 }, { 'x-request-id': 'req-1' });
    const got = await http.request(SHOP, {
      method: 'POST',
      url: 'https://api.flipkart.net/oauth-service/oauth/token?secret=query-secret',
      query: { scope: 'query-too' },
      headers: { Authorization: 'Basic header-secret' },
      json: { password: 'body-secret' },
    });
    expect(got).toEqual({ ok: 1 });
    const rows = await calls.find();
    expect(rows).toMatchObject([
      {
        ...{ businessId: 'biz-a', connectionId: 'conn-a', method: 'POST', status: 200, requestId: 'req-1' },
        url: 'https://api.flipkart.net/oauth-service/oauth/token',
      },
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/secret|query-too/);
  });

  it.each([
    [429, 'temporary'],
    [503, 'temporary'],
    [400, 'invalid'],
    [404, 'invalid'],
    [422, 'invalid'],
    [401, 'access'],
    [403, 'access'],
  ])('answer %p is %s', async (status, kind) => {
    answer(status);
    const error = await failure();
    expect([error.kind, error.retryable]).toEqual([kind, kind !== 'invalid']);
  });

  it('no answer is temporary and is logged; a refused token call means wrong keys', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed: getaddrinfo'));
    expect((await failure()).kind).toBe('temporary');
    expect(await calls.find()).toMatchObject([{ status: null }]);
    answer(400, { error: 'invalid_grant' });
    expect((await failure({ ...CALL, login: true })).kind).toBe('access');
  });

  it('does not follow a redirect, and calls no other host whatever the address says', async () => {
    answer(302, '', { location: 'https://evil.example/' });
    expect((await failure({ ...CALL, headers: { Authorization: 'Bearer token-123' } })).kind).toBe('temporary');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as [URL, RequestInit])[1].redirect).toBe('manual');
    for (const url of ['https://evil.example/x', 'http://api.flipkart.net/x', 'https://api.flipkart.net.evil.example/'])
      expect((await failure({ ...CALL, url })).kind).toBe('invalid');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says the marketplace's reason without the keys in it", async () => {
    answer(400, { errors: [{ message: 'Key my-app-secret and token abc-token are not for SKU X' }] });
    const { message } = await failure({ ...CALL, headers: { Authorization: 'Bearer abc-token' } }, ['my-app-secret']);
    expect(message).toBe('Flipkart refused it (400): Key ••• and token ••• are not for SKU X');
  });

  it('refuses an answer larger than 5 MB and one that is not JSON', async () => {
    answer(200, 'x'.repeat(5 * 1024 * 1024 + 1));
    expect((await failure()).message).toContain('did not answer');
    answer(200, '<html>');
    expect((await failure()).message).toContain('cannot be read');
  });

  it('leaves a pause between the calls of one connection, not between connections', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response('{}')));
    const started = Date.now();
    await Promise.all([1, 2, 3].map(() => http.request(SHOP, CALL)));
    expect(Date.now() - started).toBeGreaterThanOrEqual(2 * GAP_MS - 20);
    const other = Date.now();
    await http.request({ id: 'conn-b', businessId: 'biz-a' }, CALL);
    expect(Date.now() - other).toBeLessThan(GAP_MS);
  });

  it('keeps the newest 2,000 calls of a business', async () => {
    const row = { connectionId: 'conn-a', method: 'GET', url: 'u', status: 200, durationMs: 1, requestId: null };
    for (let i = 0; i < KEEP_CALLS + 100; i += 100)
      await calls.insert(
        Array.from({ length: 100 }, (_, n) => ({
          ...row,
          businessId: 'biz-a',
          createdAt: new Date(Date.UTC(2026, 0, 1) + (i + n) * 1000),
        })),
      );
    await calls.insert({ ...row, businessId: 'biz-b', createdAt: new Date(Date.UTC(2020, 0, 1)) });
    answer(200);
    await http.request(SHOP, CALL);
    expect(await calls.countBy({ businessId: 'biz-a' })).toBe(KEEP_CALLS);
    expect(await calls.countBy({ businessId: 'biz-b' })).toBe(1);
    expect(
      (await calls.findOneOrFail({ where: { businessId: 'biz-a' }, order: { createdAt: 'ASC' } })).createdAt,
    ).toEqual(new Date(Date.UTC(2026, 0, 1) + 101 * 1000));
  });
});
