import { useCallback, useEffect, useState } from 'react';
import { growthApi } from '../services/api';
import type { GrowthSettings, GrowthSettingsInput } from '../types/growth';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { PageHeader } from '../components/PageHeader';
import { LoadError } from '../components/LoadError';
import { PageTabs } from '../components/growth/PageTabs';
import { LinksTab } from '../components/growth/LinksTab';
import { GreetingsTab } from '../components/growth/GreetingsTab';
import { SummaryTab } from '../components/growth/SummaryTab';
import { ComplianceTab } from '../components/growth/ComplianceTab';
import { VoiceTab } from '../components/growth/VoiceTab';
import './SalesAgent.css';

const TABS = [
  { id: 'links', label: 'QR & website widget' },
  { id: 'greetings', label: 'Greetings' },
  { id: 'summary', label: 'Daily summary' },
  { id: 'compliance', label: 'Compliance' },
  { id: 'voice', label: 'Voice notes' },
] as const;
type TabId = (typeof TABS)[number]['id'];

export type SaveSettings = (patch: GrowthSettingsInput) => Promise<void>;

export function Growth() {
  useDocumentTitle('Growth');
  const [tab, setTab] = useState<TabId>('links');
  const [settings, setSettings] = useState<GrowthSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    growthApi
      .settings()
      .then(s => {
        setSettings(s);
        setError(null);
      })
      .catch((err: Error) => setError(err.message));
  }, []);
  useEffect(load, [load]);

  // Tabs show their own error/notice; this just keeps the shared settings row current.
  const save = useCallback<SaveSettings>(async patch => setSettings(await growthApi.saveSettings(patch)), []);

  return (
    <div className="sa-page">
      <PageHeader
        title="Growth"
        subtitle="Bring in new chats, keep customers coming back, and stay safe from WhatsApp bans"
      />
      {error && <LoadError message={`Could not load your settings: ${error}`} onRetry={load} />}

      <PageTabs tabs={TABS} value={tab} onChange={setTab} label="Growth" />

      <div role="tabpanel" id="page-panel" aria-labelledby={`tab-${tab}`}>
        {tab === 'links' && <LinksTab />}
        {tab === 'compliance' && <ComplianceTab settings={settings} onSave={save} />}
        {settings && tab === 'greetings' && <GreetingsTab settings={settings} onSave={save} />}
        {settings && tab === 'summary' && <SummaryTab settings={settings} onSave={save} />}
        {settings && tab === 'voice' && <VoiceTab settings={settings} onSave={save} />}
        {!settings && !error && tab !== 'links' && tab !== 'compliance' && <p className="sa-help">Loading…</p>}
      </div>
    </div>
  );
}
