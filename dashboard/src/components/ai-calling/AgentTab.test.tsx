import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { ToastProvider } from '../Toast';
import { AgentTab } from './AgentTab';
import type { SimPhoneDevice, VoiceAgent } from '../../services/api';

const AGENT: VoiceAgent = {
  id: 'a1',
  name: 'Advisor',
  personaName: 'Pooja',
  companyName: 'Acme',
  greeting: 'Hello',
  script: 'Ask about insurance',
  verifiedLeadCriteria: 'Wants a quote',
  defaultLanguage: 'gu-IN',
  gujaratiVoice: 'pooja_gu_customer',
  hindiVoice: 'ritu_hi_customer_warm',
  pace: 1,
  model: 'openai/gpt-oss-120b',
  maxCallSeconds: 300,
  concurrency: 1,
  maxAttempts: 2,
  retryAfterMinutes: 30,
  callingStart: '09:00',
  callingEnd: '21:00',
  callingTimezone: 'Asia/Kolkata',
  whatsappFollowup: false,
  whatsappMessage: null,
  whatsappSessionId: null,
  isDefault: true,
};

const PHONE: SimPhoneDevice = {
  id: 'p1',
  name: 'My phone',
  model: null,
  sims: [
    { slot: 0, label: 'SIM 1' },
    { slot: 1, label: 'SIM 2' },
  ],
  lastSeenAt: null,
  paidUntil: null,
  online: true,
  canControlCalls: true,
  canSendSms: true,
  canCarrySound: false,
};

describe('AgentTab with the own SIM and a recorded voice', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  const Page = ({ start }: { start: VoiceAgent }) => {
    const [agent, setAgent] = useState(start);
    return (
      <ToastProvider>
        <AgentTab agents={[agent]} agent={agent} phones={[PHONE]} onPick={() => undefined} onSaved={setAgent} />
      </ToastProvider>
    );
  };

  it('calls from the chosen SIM, and says when Artha cannot talk on it yet', async () => {
    const fetch = vi.fn((input: string, init?: RequestInit) =>
      Promise.resolve(new Response(input.includes('/agents/') ? (init?.body as string) : '[]', { status: 200 })),
    );
    vi.stubGlobal('fetch', fetch);
    render(<Page start={AGENT} />);
    fireEvent.change(screen.getByLabelText(en.aiCalling.agent.from), { target: { value: 'p1/1' } });
    expect(screen.getByRole('alert').textContent).toBe(en.simPhone.soundOff);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.aiCalling.agent.saveChanges) }));
    await vi.waitFor(() => expect(fetch.mock.calls.some(([url]) => url.includes('/ai-calling/agents/a1'))).toBe(true));
    const [, init] = fetch.mock.calls.find(([url]) => url.includes('/ai-calling/agents/a1'))!;
    expect(JSON.parse(init!.body as string)).toMatchObject({ simPhoneId: 'p1', simSlot: 1 });
  });

  it('lets the AI answer calls ringing on the phone, set up in the agent', async () => {
    const fetch = vi.fn((input: string, init?: RequestInit) =>
      Promise.resolve(new Response(input.includes('/agents/') ? (init?.body as string) : '[]', { status: 200 })),
    );
    vi.stubGlobal('fetch', fetch);
    render(<Page start={AGENT} />);
    expect(screen.queryByLabelText(en.aiCalling.agent.incoming)).toBeNull(); // only with a phone of its own
    fireEvent.change(screen.getByLabelText(en.aiCalling.agent.from), { target: { value: 'p1/0' } });
    fireEvent.change(screen.getByLabelText(en.aiCalling.agent.incoming), { target: { value: 'missed' } });
    fireEvent.change(screen.getByLabelText(en.aiCalling.agent.incomingAfter), { target: { value: '90' } });
    fireEvent.change(screen.getByLabelText(en.aiCalling.agent.incomingWhen), { target: { value: 'agent' } });
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.aiCalling.agent.saveChanges) }));
    await vi.waitFor(() => expect(fetch.mock.calls.some(([url]) => url.includes('/ai-calling/agents/a1'))).toBe(true));
    const [, init] = fetch.mock.calls.find(([url]) => url.includes('/ai-calling/agents/a1'))!;
    expect(JSON.parse(init!.body as string)).toMatchObject({
      simPhoneId: 'p1',
      incomingMode: 'missed',
      incomingAfterSeconds: 60, // the most the server takes
      incomingHours: 'agent',
    });
  });

  it('keeps what was typed when the recorded voice is removed', async () => {
    vi.stubGlobal('confirm', () => true);
    vi.stubGlobal('fetch', (input: string) =>
      Promise.resolve(new Response(input.includes('/recording') ? JSON.stringify(AGENT) : '[]', { status: 200 })),
    );
    render(<Page start={{ ...AGENT, recordingName: 'Offer', recordingSeconds: 9 }} />);
    expect(screen.queryByLabelText(en.aiCalling.agent.greeting)).toBeNull(); // nobody says it
    fireEvent.change(screen.getByLabelText(en.aiCalling.agent.company), { target: { value: 'New name' } });
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.aiCalling.agent.removeVoice) }));
    await screen.findByLabelText(en.aiCalling.agent.greeting);
    expect(screen.getByLabelText<HTMLInputElement>(en.aiCalling.agent.company).value).toBe('New name');
  });
});

describe('AgentTab saving', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const mount = () => {
    const fetch = vi.fn((input: string, init?: RequestInit) =>
      Promise.resolve(
        new Response(input.includes('/ai-calling/agents/') ? (init?.body as string) : '[]', { status: 200 }),
      ),
    );
    vi.stubGlobal('fetch', fetch);
    const { container } = render(
      <ToastProvider>
        <AgentTab agents={[AGENT]} agent={AGENT} onPick={() => undefined} onSaved={() => undefined} />
      </ToastProvider>,
    );
    return { fetch, container };
  };
  const saveButton = () => screen.getByRole('button', { name: new RegExp(en.aiCalling.agent.saveChanges) });

  it('sends whole numbers only, which the server accepts', async () => {
    const { fetch } = mount();
    const concurrency = [...document.querySelectorAll<HTMLInputElement>('input[type=number]')].find(
      i => i.max === '10',
    )!;
    fireEvent.change(concurrency, { target: { value: '2.6' } });
    fireEvent.click(saveButton());
    await vi.waitFor(() => expect(fetch.mock.calls.some(([url]) => url.includes('/ai-calling/agents/a1'))).toBe(true));
    const [, init] = fetch.mock.calls.find(([url]) => url.includes('/ai-calling/agents/a1'))!;
    expect(JSON.parse(init!.body as string)).toMatchObject({ concurrency: 3 });
  });

  it('will not save with an empty field, and says why', () => {
    mount();
    fireEvent.change(screen.getByDisplayValue('Pooja'), { target: { value: '  ' } });
    expect(screen.getByText(en.aiCalling.agent.missingError)).toBeTruthy();
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it('stops text at the length the server takes', () => {
    mount();
    expect(screen.getByDisplayValue('Ask about insurance').getAttribute('maxlength')).toBe('8000');
    expect(screen.getByDisplayValue('Hello').getAttribute('maxlength')).toBe('1000');
  });
});
