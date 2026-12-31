import type { Request, Response } from 'express';
import { GoogleOAuthCallbackController } from '../../modules/integrations/google/google.controller';
import { NO_DASHBOARD, sendConnectResult } from './connect-result-page';

const fakeRes = () => {
  const res = {
    status: jest.fn(),
    type: jest.fn(),
    send: jest.fn((_html: string) => undefined),
    redirect: jest.fn(),
    clearCookie: jest.fn(),
  };
  res.status.mockReturnValue(res);
  res.type.mockReturnValue(res);
  return res;
};
const req = { headers: { host: 'artha.example.com' }, protocol: 'https' } as unknown as Request;

describe('sendConnectResult', () => {
  it('escapes the error text', () => {
    const res = fakeRes();
    sendConnectResult(res as unknown as Response, 'Google', '<script>x</script>');
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send.mock.calls[0][0]).toContain('&lt;script&gt;');
    expect(res.send.mock.calls[0][0]).not.toContain('<script>');
  });
});

describe('Google sign-in callback for an API-only customer', () => {
  const google = {
    returnToOf: jest.fn(),
    completeAuth: jest.fn(),
    verifyCallbackBrowser: jest.fn(),
  };
  const businesses = { nameOf: jest.fn() };
  const ctrl = new GoogleOAuthCallbackController(google as never, businesses as never);

  it('shows the done page instead of sending them to the dashboard', async () => {
    google.returnToOf.mockReturnValue(NO_DASHBOARD);
    google.completeAuth.mockResolvedValue({ returnTo: NO_DASHBOARD });
    const res = fakeRes();
    await ctrl.callback('code', 'state', undefined, req, res as unknown as Response);
    expect(res.redirect).not.toHaveBeenCalled();
    expect(res.send.mock.calls[0][0]).toContain('Google is connected');
  });

  it('shows the error on the page when Google refuses', async () => {
    google.returnToOf.mockReturnValue(NO_DASHBOARD);
    google.completeAuth.mockRejectedValue(new Error('Token exchange failed'));
    const res = fakeRes();
    await ctrl.callback('code', 'state', undefined, req, res as unknown as Response);
    expect(res.send.mock.calls[0][0]).toContain('Token exchange failed');
  });

  it('still redirects a dashboard sign-in back to the dashboard', async () => {
    google.returnToOf.mockReturnValue('https://app.example.com');
    google.completeAuth.mockResolvedValue({ returnTo: 'https://app.example.com' });
    const res = fakeRes();
    await ctrl.callback('code', 'state', undefined, req, res as unknown as Response);
    expect(res.redirect).toHaveBeenCalledWith('https://app.example.com/integrations?google=connected');
  });
});
