import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '../i18n';
import en from '../i18n/locales/en.json';
import { Login } from './Login';

describe('Login', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const typeKeyAndConnect = (key: string) => {
    fireEvent.click(screen.getByRole('button', { name: en.login.useApiKey }));
    fireEvent.change(screen.getByLabelText(en.login.apiKey), { target: { value: key } });
    fireEvent.click(screen.getByRole('button', { name: en.login.connect }));
  };

  it('links the terms and the privacy policy people agree to', () => {
    render(<Login onLogin={vi.fn()} />);
    expect(screen.getByRole('link', { name: en.login.terms }).getAttribute('href')).toBe('/terms.html');
    expect(screen.getByRole('link', { name: en.login.privacy }).getAttribute('href')).toBe('/privacy-policy.html');
  });

  it('asks for a key instead of calling the server when the field is empty', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);
    typeKeyAndConnect('   ');
    expect(screen.getByText(en.login.apiKeyRequired)).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
    expect(onLogin).not.toHaveBeenCalled();
  });

  it('signs in with a key the server accepts, sending it in the X-API-Key header', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetch);
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);
    typeKeyAndConnect('owa_test_key');
    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledWith('owa_test_key'));
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/auth\/validate$/);
    expect((init.headers as Record<string, string>)['X-API-Key']).toBe('owa_test_key');
  });

  it("shows the server's reason for a refused key, and does not sign in", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, json: () => Promise.resolve({ message: 'Key revoked' }) }),
    );
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);
    typeKeyAndConnect('owa_old');
    expect(await screen.findByText('Key revoked')).toBeTruthy();
    expect(onLogin).not.toHaveBeenCalled();
  });

  it('says the server cannot be reached when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    render(<Login onLogin={vi.fn()} />);
    typeKeyAndConnect('owa_x');
    expect(await screen.findByText(en.login.connectionError)).toBeTruthy();
  });

  const logIn = (loginId: string, password: string) => {
    fireEvent.change(screen.getByLabelText(en.login.loginId), { target: { value: loginId } });
    fireEvent.change(screen.getByLabelText(en.login.password), { target: { value: password } });
    fireEvent.click(screen.getByRole('button', { name: en.login.signIn }));
  };

  it('logs in with an ID and password by default, and signs in with the session key it returns', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ apiKey: 'owa_session' }) });
    vi.stubGlobal('fetch', fetch);
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);
    logIn('  ramesh.patel ', 'long enough password');
    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledWith('owa_session'));
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/accounts\/login$/);
    expect(JSON.parse(init.body as string)).toEqual({ loginId: 'ramesh.patel', password: 'long enough password' });
  });

  it('asks for both fields, and shows a refused login without signing in', async () => {
    const fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: () => Promise.resolve({ message: 'Wrong login ID or password' }),
    });
    vi.stubGlobal('fetch', fetch);
    const onLogin = vi.fn();
    render(<Login onLogin={onLogin} />);
    logIn('ramesh', '');
    expect(screen.getByText(en.login.loginIdRequired)).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
    logIn('ramesh', 'wrong');
    expect(await screen.findByText('Wrong login ID or password')).toBeTruthy();
    expect(onLogin).not.toHaveBeenCalled();
  });

  it('says to wait when the server rate-limits the login', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429, json: () => Promise.resolve({}) }));
    render(<Login onLogin={vi.fn()} />);
    logIn('ramesh', 'whatever123');
    expect(await screen.findByText(en.login.tooManyTries)).toBeTruthy();
  });
});
