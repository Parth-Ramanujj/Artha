import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { RoleProvider } from '../../hooks/useRole';
import { ToastProvider } from '../Toast';
import { SetupPanel } from './SetupPanel';
import type { AiCallingSetup } from '../../services/api';

const CONFIG = {
  overrideAgentSettings: true,
  telephony: 'auto',
  twilioMode: 'auto',
  exotelApiHost: 'api.in.exotel.com',
  stt: 'sarvam',
  ttsGujarati: 'sarvam',
  ttsHindi: 'sarvam',
  ttsEnglish: 'sarvam',
  sarvamGujaratiVoice: 'pooja_gu_customer',
  sarvamHindiVoice: 'ritu_hi_customer_warm',
  elevenVoiceId: '',
  elevenModel: 'eleven_turbo_v2_5',
  elevenOutputFormat: 'ulaw_8000',
  chariotVoiceId: '',
  llm: 'groq',
  groqModel: 'openai/gpt-oss-120b',
  llmBaseUrl: '',
  llmModel: '',
};

const SETUP = {
  sarvamKey: false,
  groqKey: false,
  telephonyProvider: null,
  telephonyError: null,
  twilioConfigured: false,
  twilioAccountType: null,
  twilioNumberOwned: null,
  twilioVerifiedCallerIds: null,
  twilioError: null,
  publicUrl: null,
  publicUrlReachable: null,
  readyForPhoneCalls: false,
  agentOverrides: {},
  serverPort: 2785,
} as AiCallingSetup;

const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

describe('SetupPanel business picker', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const renderAs = (role: 'admin' | 'operator') => {
    localStorage.setItem('artha_user_role', role);
    const fetch = vi.fn((input: string) => {
      if (input.endsWith('/businesses'))
        return json([
          { id: 'b1', name: 'Acme Insurance', slug: 'acme' },
          { id: 'd', name: 'Default', slug: 'default' },
        ]);
      if (input.includes('/ai-calling/providers')) {
        const own = input.includes('businessId=');
        return json({ config: CONFIG, secrets: { SARVAM_API_KEY: own ? 'platform' : 'saved' } });
      }
      return json({});
    });
    vi.stubGlobal('fetch', fetch);
    render(
      <RoleProvider>
        <ToastProvider>
          <SetupPanel setup={SETUP} onChanged={() => undefined} />
        </ToastProvider>
      </RoleProvider>,
    );
    return fetch;
  };

  it('lets the super admin pick a business (not Default) and loads that business setup', async () => {
    const fetch = renderAs('admin');
    const picker = (await screen.findByLabelText(en.aiCalling.setup.scope.label)) as HTMLSelectElement;
    expect([...picker.options].map(o => o.text)).toEqual([en.aiCalling.setup.scope.platform, 'Acme Insurance']);

    fireEvent.change(picker, { target: { value: 'b1' } });
    await vi.waitFor(() =>
      expect(fetch.mock.calls.map(([url]) => url)).toContainEqual(
        expect.stringContaining('/ai-calling/providers?businessId=b1'),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: /API Keys & Credentials/ }));
    expect((await screen.findAllByText(en.aiCalling.setup.scope.usingPlatform)).length).toBeGreaterThan(0);
    expect(screen.getByText(en.aiCalling.setup.scope.hint)).toBeTruthy();
  });

  it('shows no picker to a customer login', async () => {
    const fetch = renderAs('operator');
    await new Promise(r => setTimeout(r, 50));
    expect(screen.queryByLabelText(en.aiCalling.setup.scope.label)).toBeNull();
    expect(fetch.mock.calls.map(([url]) => url)).not.toContainEqual(expect.stringContaining('/businesses'));
  });
});
