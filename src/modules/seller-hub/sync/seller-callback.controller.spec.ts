import type { Request, Response } from 'express';
import { SellerCallbackController } from './seller-callback.controller';

describe('SellerCallbackController', () => {
  const runAll = jest.fn().mockResolvedValue(undefined);
  const finishLogin = jest.fn();
  const controller = new SellerCallbackController({ finishLogin } as never, { runAll } as never);
  const req = (headers: Record<string, string>) =>
    ({
      headers: { host: 'artha.example', 'x-forwarded-proto': 'https', ...headers },
      protocol: 'https',
    }) as never as Request;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.DASHBOARD_URL;
  });
  afterEach(() => delete process.env.SELLER_HUB_CRON_SECRET);

  it('the timer address is not there without a secret, refuses a wrong one, and waits for the work', async () => {
    await expect(controller.tick(req({ authorization: 'Bearer ' }))).rejects.toMatchObject({ status: 404 });
    process.env.SELLER_HUB_CRON_SECRET = 'cron-secret';
    for (const authorization of ['', 'Bearer ', 'Bearer cron-secre', 'Bearer cron-secret2'])
      await expect(controller.tick(req({ authorization }))).rejects.toMatchObject({ status: 403 });
    expect(runAll).not.toHaveBeenCalled();
    expect(await controller.tick(req({ authorization: 'Bearer cron-secret' }))).toEqual({ ok: true });
    expect(runAll).toHaveBeenCalledTimes(1);
  });

  describe('the page Etsy comes back to', () => {
    const go = async ([code, state, error]: (string | undefined)[], cookie?: string) => {
      const res = { redirect: jest.fn(), clearCookie: jest.fn() };
      await controller.etsy(code, state, error, req(cookie ? { cookie } : {}), res as never as Response);
      return new URL((res.redirect.mock.calls as [string][])[0][0]);
    };

    it('finishes only in the browser that started it', async () => {
      const url = await go(['code', 'state-1'], 'artha_seller_login=state-2');
      expect([url.origin, url.pathname]).toEqual(['https://artha.example', '/seller-hub']);
      expect(url.searchParams.get('loginError')).toContain('same browser');
      await go(['code', 'state-1']);
      expect(finishLogin).not.toHaveBeenCalled();
    });

    it('goes back to the connections, also after a refusal', async () => {
      finishLogin.mockResolvedValueOnce({ returnTo: 'https://app.example' });
      const cookie = 'artha_seller_login=state-1';
      expect((await go(['code', 'state-1'], cookie)).href).toBe(
        'https://app.example/seller-hub?tab=connections&login=done',
      );
      expect((await go([undefined, 'state-1', 'The user said no'], cookie)).searchParams.get('loginError')).toBe(
        'The user said no',
      );
      finishLogin.mockRejectedValueOnce(new Error('SQLITE: something internal'));
      expect((await go(['code', 'state-1'], cookie)).searchParams.get('loginError')).toBe(
        'The login did not work. Press Log in again.',
      );
    });
  });
});
