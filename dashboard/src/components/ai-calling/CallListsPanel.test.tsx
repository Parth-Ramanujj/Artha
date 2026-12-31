import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '../../i18n';
import { ToastProvider } from '../Toast';
import { CallListsPanel } from './CallListsPanel';
import { aiCallingApi, type CallListSummary, type VoiceAgent } from '../../services/api';

const LIST: CallListSummary = {
  id: 'l1',
  name: 'Bhavnagar shops',
  source: 'phone',
  createdAt: new Date().toISOString(),
  total: 3,
  counts: { new: 2, interested: 1 },
};

describe('CallListsPanel', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows saved lists with counts, opens one, and AI-calls it only after the consent box is ticked', async () => {
    vi.spyOn(aiCallingApi, 'callLists').mockResolvedValue({ items: [LIST], total: 1 });
    vi.spyOn(aiCallingApi, 'callListContacts').mockResolvedValue({
      items: [
        {
          id: 'c1',
          phone: '+919876543210',
          name: 'Ramesh',
          company: 'Hardware shop',
          about: null,
          status: 'interested',
          score: 82,
          temperature: 'hot',
          lastSummary: 'Wants a listing',
          nextStep: 'Send the price',
          notes: null,
          calls: 1,
          lastCallAt: null,
        },
      ],
      total: 1,
    });
    const call = vi.spyOn(aiCallingApi, 'callTheList').mockResolvedValue({ queued: 2, skipped: 0 } as never);
    render(
      <ToastProvider>
        <CallListsPanel agent={{ id: 'a1', name: 'Sales' } as VoiceAgent} />
      </ToastProvider>,
    );
    const card = await screen.findByText('Bhavnagar shops');
    expect(screen.getByText(/Interested\s*1/)).toBeTruthy();
    fireEvent.click(card);
    expect(await screen.findByText('Send the price')).toBeTruthy();
    expect(screen.getByText('Score 82/100')).toBeTruthy();
    const start = screen.getByRole('button', { name: /Start AI calls/ }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(start);
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith('l1', { agentId: 'a1', only: 'new', consentConfirmed: true }),
    );
  });
});
