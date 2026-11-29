import { instagramAuthorizeUrl, instagramExchangeCode } from './instagram-login.api';

const app = { clientId: 'cid', clientSecret: 'sec', redirectUri: 'https://x.test/cb' };
const reply = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

describe('instagram-login.api', () => {
  afterEach(() => jest.restoreAllMocks());

  it('builds the instagram.com authorize link with business scopes', () => {
    const url = new URL(instagramAuthorizeUrl(app, 'st'));
    expect(url.host).toBe('www.instagram.com');
    expect(url.searchParams.get('state')).toBe('st');
    expect(url.searchParams.get('scope')).toContain('instagram_business_manage_messages');
  });

  it('swaps the code for a 60-day token and the professional account id', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockImplementationOnce(() => reply({ data: [{ access_token: 'IGshort', user_id: 'app-scoped' }] }))
      .mockImplementationOnce(() => reply({ access_token: 'IGlong', expires_in: 100 }))
      .mockImplementationOnce(() => reply({ user_id: '1784', username: 'shop' }));
    const res = await instagramExchangeCode(app, 'code');
    expect(res.accessToken).toBe('IGlong');
    expect(res.userId).toBe('1784');
    expect(res.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("surfaces Instagram's error message", async () => {
    jest.spyOn(global, 'fetch').mockImplementationOnce(() => reply({ error_message: 'Invalid code' }, 400));
    await expect(instagramExchangeCode(app, 'bad')).rejects.toThrow('Invalid code');
  });
});
