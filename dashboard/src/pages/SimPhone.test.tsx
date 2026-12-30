import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import { ToastProvider } from '../components/Toast';
import { RoleProvider } from '../hooks/useRole';
import type { SimCallRow, SimLiveCall, SimPhoneDevice } from '../services/api';
import { SimPhone } from './SimPhone';

const PHONE: SimPhoneDevice = {
  id: 'p1',
  name: 'Shop phone',
  model: 'Pixel',
  sims: [
    { slot: 0, label: 'Jio' },
    { slot: 1, label: 'Airtel' },
  ],
  lastSeenAt: null,
  paidUntil: null,
  online: true,
  canControlCalls: true,
  canSendSms: true,
  canCarrySound: false,
};
const RINGING: SimLiveCall = {
  id: 'c1',
  phoneId: 'p1',
  direction: 'in',
  number: '+919876543210',
  contactName: 'Asha',
  status: 'ringing',
  outcome: null,
  error: null,
  startedAt: new Date().toISOString(),
  answeredAt: null,
  durationSeconds: 0,
  automatic: false,
  muted: false,
  route: null,
  talkedSeconds: 0,
};
const PAST: SimCallRow = {
  ...RINGING,
  status: 'ended',
  outcome: 'answered',
  durationSeconds: 40,
};
const TALK = {
  id: 'ai1',
  phone: '+919876543210',
  channel: 'phone',
  status: 'completed',
  summary: 'Wants the price list.',
  createdAt: new Date().toISOString(),
};
const texts = en.simPhone;

describe('SimPhone', () => {
  let client: QueryClient;
  afterEach(() => {
    client.clear();
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const mount = async (phones: SimPhoneDevice[], calls: SimLiveCall[] = [], history: SimCallRow[] = []) => {
    await i18n.changeLanguage('en');
    localStorage.setItem('artha_user_role', 'admin');
    const sent: { path: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string, init?: RequestInit) => {
        if (init?.method) sent.push({ path: input, body: JSON.parse(init.body as string) });
        const body = input.endsWith('/live')
          ? { phones, calls }
          : input.endsWith('/pair-codes')
            ? {
                code: 'ABCDEFGHJK',
                qr: 'data:image/png;base64,x',
                appUrl: 'https://x.test/assets/artha-sim.apk',
                appQr: 'data:image/png;base64,y',
              }
            : input.includes('/report')
              ? { calls: 12, answered: 7, talkSeconds: 95, positive: 3, leads: 2 }
              : input.includes('/ai-calling/calls/')
                ? { ...TALK, transcript: [{ role: 'customer', text: 'Send me the price list', at: TALK.createdAt }] }
                : { items: history, total: history.length };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      }),
    );
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <RoleProvider>
          <ToastProvider>
            <SimPhone />
          </ToastProvider>
        </RoleProvider>
      </QueryClientProvider>,
    );
    return sent;
  };
  const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

  it('calls the number from the keypad with the chosen SIM', async () => {
    const sent = await mount([PHONE]);
    fireEvent.change(await screen.findByLabelText(texts.number), { target: { value: '98765' } });
    fireEvent.click(button('4'));
    fireEvent.change(screen.getByLabelText(texts.sim), { target: { value: '1' } });
    fireEvent.click(button(texts.call));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      path: '/api/sim-phone/calls',
      body: { phoneId: 'p1', number: '987654', simSlot: 1 },
    });
  });

  it('answers an incoming call', async () => {
    const sent = await mount([PHONE], [RINGING]);
    fireEvent.click(await screen.findByRole('button', { name: texts.actions.answer }));
    await waitFor(() => expect(sent).toMatchObject([{ path: '/api/sim-phone/calls/c1/action' }]));
    expect(sent[0].body).toEqual({ action: 'answer' });
    expect(screen.queryByRole('button', { name: texts.actions.hold })).toBeNull();
  });

  it('shows how long the call lasts even when the clock of this PC is wrong', async () => {
    const answeredAt = new Date(Date.now() + 17_000).toISOString();
    await mount([PHONE], [{ ...RINGING, status: 'active', answeredAt, talkedSeconds: 65 }]);
    expect(await screen.findByText(/^Talking 1:0[5-7]$/)).toBeTruthy();
  });

  it('does not offer calls or SMS while the phone is away', async () => {
    await mount([{ ...PHONE, online: false }]);
    fireEvent.change(await screen.findByLabelText(texts.number), { target: { value: '98765 43210' } });
    fireEvent.change(screen.getByRole('textbox', { name: /SMS text/ }), { target: { value: 'Hi' } });
    expect(button(texts.call).disabled).toBe(true);
    expect(button(texts.sms.send).disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe(texts.phoneOffline);
  });

  it('shows one code to pair with, for the address of this page', async () => {
    const sent = await mount([]);
    await screen.findByText(texts.noPhone);
    fireEvent.click(button(texts.pair.button));
    expect((await screen.findByAltText(texts.pair.qr)).getAttribute('src')).toContain('data:image/png');
    expect(screen.getByText('ABCDE-FGHJK')).toBeTruthy();
    expect(sent).toEqual([{ path: '/api/sim-phone/pair-codes', body: { server: window.location.origin } }]);
    // The wizard also lets the customer get the app: a download link and a QR to scan on the phone.
    expect(screen.getByRole<HTMLAnchorElement>('link', { name: texts.pair.download }).getAttribute('href')).toBe(
      'https://x.test/assets/artha-sim.apk',
    );
    expect(screen.getByAltText(texts.pair.scanToInstall).getAttribute('src')).toContain('data:image/png');
  });

  it('shows what an AI call gave and opens its conversation', async () => {
    const byAi = {
      automatic: true,
      aiCallId: 'ai1',
      reply: 'interested',
      summary: TALK.summary,
      leadId: 'l1',
    } as const;
    await mount([PHONE], [], [{ ...PAST, ...byAi }]);
    const row = (await screen.findByText(TALK.summary)).closest('tr')!;
    expect(row.textContent).toContain(en.aiCalling.outcome.interested);
    expect(row.textContent).toContain(texts.lead);
    expect(screen.queryByText(texts.note.add)).toBeNull();
    fireEvent.click(button(texts.seeTalk));
    expect(await screen.findByText('Send me the price list')).toBeTruthy();
  });

  it('keeps the conversation from someone who may not open AI Calling', async () => {
    localStorage.setItem('artha_allowed_features', JSON.stringify(['/sim-phone']));
    await mount([PHONE], [], [{ ...PAST, automatic: true, aiCallId: 'ai1', summary: TALK.summary }]);
    await screen.findByText(TALK.summary);
    expect(screen.queryByText(texts.seeTalk)).toBeNull();
  });

  it('saves what was said on a call the person talked on', async () => {
    const sent = await mount([PHONE], [], [PAST]);
    fireEvent.click(await screen.findByText(texts.note.add));
    fireEvent.change(screen.getByLabelText(texts.note.reply), { target: { value: 'callback' } });
    fireEvent.change(screen.getByLabelText(texts.columns.talk), { target: { value: 'Tomorrow at 5' } });
    fireEvent.click(button(texts.note.save));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ path: '/api/sim-phone/calls/c1', body: { reply: 'callback', note: 'Tomorrow at 5' } });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('lists the calls behind a number, for the chosen days', async () => {
    await mount([PHONE]);
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${texts.report.positive}\\s*3$`) }));
    fireEvent.click(button(en.aiCalling.dashboard.days['7']));
    const asked = () => vi.mocked(fetch).mock.calls.map(([url]) => url as string);
    await waitFor(() => expect(asked()).toContain('/api/sim-phone/calls?only=positive&days=7&limit=50'));
    expect(asked()).toContain('/api/sim-phone/report?days=7');
  });
});
