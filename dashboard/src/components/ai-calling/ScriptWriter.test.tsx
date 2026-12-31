import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '../../i18n';
import { ToastProvider } from '../Toast';
import { ScriptWriter } from './ScriptWriter';
import { aiCallingApi, type VoiceAgent } from '../../services/api';

describe('ScriptWriter', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("sends the owner's words with the agent's language and hands back the draft", async () => {
    const draft = { script: 'Who we are', greeting: 'નમસ્તે', verifiedLeadCriteria: 'Books a demo' };
    const api = vi.spyOn(aiCallingApi, 'draftScript').mockResolvedValue(draft);
    const onDraft = vi.fn();
    render(
      <ToastProvider>
        <ScriptWriter
          agent={{ id: 'a1', name: 'Sales', companyName: 'Artha', defaultLanguage: 'gu-IN' } as VoiceAgent}
          onDraft={onDraft}
        />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Write with AI/ }));
    const write = screen.getByRole('button', { name: /^Write$/ }) as HTMLButtonElement;
    expect(write.disabled).toBe(true); // fewer than 10 letters
    fireEvent.change(screen.getByLabelText(/What do you sell/), { target: { value: 'WhatsApp auto-reply for shops' } });
    fireEvent.click(write);
    await waitFor(() => expect(onDraft).toHaveBeenCalledWith(draft));
    expect(api).toHaveBeenCalledWith(
      expect.objectContaining({
        companyName: 'Artha',
        language: 'gu-IN',
        agentId: 'a1',
        sells: 'WhatsApp auto-reply for shops',
      }),
    );
  });
});
