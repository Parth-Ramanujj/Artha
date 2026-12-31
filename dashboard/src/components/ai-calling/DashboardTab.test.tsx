import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { DashboardTab } from './DashboardTab';

const summary = (days: number, calls: number) => ({
  days,
  from: '2026-12-16T18:30:00.000Z',
  totals: {
    calls,
    connected: calls ? 2 : 0,
    verified: calls ? 1 : 0,
    hot: calls ? 1 : 0,
    talkSeconds: calls ? 150 : 0,
    avgTalkSeconds: calls ? 75 : 0,
    connectRate: calls ? 0.5 : 0,
    verifyRate: calls ? 0.5 : 0,
  },
  outcomes: {
    interested: calls ? 1 : 0,
    callback: 0,
    not_interested: calls ? 1 : 0,
    wrong_number: 0,
    do_not_call: 0,
    no_conversation: 0,
  },
  daily: Array.from({ length: days }, (_, i) => ({
    date: `2026-12-${String(23 - days + 1 + i).padStart(2, '0')}`,
    calls: 0,
    connected: 0,
    verified: 0,
  })),
});

describe('AI calling dashboard', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const mount = (calls: number) => {
    const fetch = vi.fn((input: string) => {
      const days = Number(new URL(input, 'http://x').searchParams.get('days'));
      return Promise.resolve(new Response(JSON.stringify(summary(days, calls)), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetch);
    const onJump = vi.fn();
    render(<DashboardTab refreshKey={0} live={3} ready onJump={onJump} />);
    return { fetch, onJump };
  };

  it('shows the totals and rates for 7 days, then reloads for another period', async () => {
    const { fetch } = mount(4);
    expect(await screen.findByText('50% of calls')).toBeTruthy();
    expect(screen.getByText('50% of connected')).toBeTruthy();
    expect(screen.getByText('1m 15s')).toBeTruthy();
    expect(screen.getByText('3 queued or on a call now')).toBeTruthy();
    expect(fetch.mock.calls[0][0]).toContain('/ai-calling/dashboard?days=7');

    fireEvent.click(screen.getByRole('button', { name: en.aiCalling.dashboard.days['30'] }));
    await vi.waitFor(() => expect(fetch.mock.calls.at(-1)?.[0]).toContain('days=30'));
    expect(screen.getByRole('button', { name: en.aiCalling.dashboard.days['30'] }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('says what to do when there are no calls, and its buttons open the other tabs', async () => {
    const { onJump } = mount(0);
    expect(await screen.findByText(en.aiCalling.dashboard.empty)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.aiCalling.dashboard.go.lists) }));
    expect(onJump).toHaveBeenCalledWith('lists');
  });
});
