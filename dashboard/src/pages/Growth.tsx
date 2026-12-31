import { useCallback, useEffect, useState } from 'react';
import { useMt } from '../i18n/marketing';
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

type TabId = 'links' | 'greetings' | 'summary' | 'compliance' | 'voice';

export type SaveSettings = (patch: GrowthSettingsInput) => Promise<void>;

export function Growth() {
  const mt = useMt();
  useDocumentTitle(mt('Growth'));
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

  const tabs: { id: TabId; label: string }[] = [
    { id: 'links', label: mt('QR & website widget') },
    { id: 'greetings', label: mt('Greetings') },
    { id: 'summary', label: mt('Daily summary') },
    { id: 'compliance', label: mt('Compliance') },
    { id: 'voice', label: mt('Voice notes') },
  ];

  return (
    <div className="sa-page marketing-page">
      <PageHeader
        title={mt('Growth')}
        subtitle={mt('Bring in new chats, keep customers coming back, and stay safe from WhatsApp bans')}
      />
      {error !== null && (
        <LoadError message={mt('Could not load your settings: {{reason}}', { reason: error })} onRetry={load} />
      )}

      <PageTabs tabs={tabs} value={tab} onChange={setTab} label={mt('Growth')} />

      <div role="tabpanel" id="page-panel" aria-labelledby={`tab-${tab}`}>
        {tab === 'links' && <LinksTab />}
        {tab === 'compliance' && <ComplianceTab settings={settings} onSave={save} />}
        {settings && tab === 'greetings' && <GreetingsTab settings={settings} onSave={save} />}
        {settings && tab === 'summary' && <SummaryTab settings={settings} onSave={save} />}
        {settings && tab === 'voice' && <VoiceTab settings={settings} onSave={save} />}
        {!settings && error === null && tab !== 'links' && tab !== 'compliance' && (
          <p className="sa-help">{mt('Loading…')}</p>
        )}
      </div>
    </div>
  );
}
