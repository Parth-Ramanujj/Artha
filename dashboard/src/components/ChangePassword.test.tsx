import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '../i18n';
import en from '../i18n/locales/en.json';
import { ToastProvider } from './Toast';
import { ChangePassword } from './ChangePassword';

describe('ChangePassword', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const openAndFill = (current: string, next: string, confirm: string) => {
    render(
      <ToastProvider>
        <ChangePassword collapsed={false} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: en.account.changePassword }));
    fireEvent.change(screen.getByLabelText(en.account.current), { target: { value: current } });
    fireEvent.change(screen.getByLabelText(en.account.new), { target: { value: next } });
    fireEvent.change(screen.getByLabelText(en.account.confirm), { target: { value: confirm } });
    fireEvent.submit(screen.getByLabelText(en.account.current).closest('form')!);
  };

  it('checks the new password in the browser before calling the server', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    openAndFill('old password 1', 'short', 'short');
    expect(screen.getByRole('alert').textContent).toBe(en.account.tooShort.replace('{{count}}', '10'));
    fireEvent.change(screen.getByLabelText(en.account.confirm), { target: { value: 'different value' } });
    fireEvent.change(screen.getByLabelText(en.account.new), { target: { value: 'new password 22' } });
    fireEvent.submit(screen.getByLabelText(en.account.current).closest('form')!);
    expect(screen.getByRole('alert').textContent).toBe(en.account.mismatch);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends the current and new password, and shows the server refusal', async () => {
    const fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: () => Promise.resolve({ message: 'The current password is wrong' }),
    });
    vi.stubGlobal('fetch', fetch);
    openAndFill('wrong current', 'new password 22', 'new password 22');
    expect(await screen.findByText('The current password is wrong')).toBeTruthy();
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/accounts\/me\/password$/);
    expect(JSON.parse(init.body as string)).toEqual({
      currentPassword: 'wrong current',
      newPassword: 'new password 22',
    });
  });
});
