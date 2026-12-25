import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { ToastProvider } from '../Toast';
import { AgentTab } from './AgentTab';
import type { VoiceAgent } from '../../services/api';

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
