import { useCallback, useEffect, useState } from 'react';
import { metaAdsApi } from '../services/api';
import type { MetaAdsAccount } from '../types/metaAds';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { PageHeader } from '../components/PageHeader';
import { LoadError } from '../components/LoadError';
import { GuideTab } from '../components/meta-ads/GuideTab';
import { SetupTab } from '../components/meta-ads/SetupTab';
import { CampaignsTab } from '../components/meta-ads/CampaignsTab';
import { CreateAdTab } from '../components/meta-ads/CreateAdTab';
import './SalesAgent.css';

const TABS = [
  { id: 'campaigns', label: 'Campaigns' },
  { id: 'create', label: 'New ad' },
  { id: 'setup', label: 'Setup' },
  { id: 'guide', label: 'How to start' },
] as const;
type TabId = (typeof TABS)[number]['id'];

/** Run Facebook, Instagram and WhatsApp ads from the dashboard. */
export function MetaAds() {
  useDocumentTitle('Meta Ads');
  const [account, setAccount] = useState<MetaAdsAccount | null>(null);
  const [tab, setTab] = useState<TabId>('campaigns');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const refresh = useCallback(() => {
    metaAdsApi
      .account()
      .then(a => {
        setAccount(a);
        setError(null);
        if (!a.connected) setTab(t => (t === 'campaigns' || t === 'create' ? 'guide' : t));
      })
      .catch((err: Error) => setError(err.message));
  }, []);
  useEffect(refresh, [refresh]);

  const connected = account?.connected === true;
  const needsLogin = !connected && (tab === 'campaigns' || tab === 'create');

  return (
    <div className="sa-page">
      <PageHeader title="Meta Ads" subtitle="Create, start, pause and track ads on Facebook, Instagram and WhatsApp" />
      {error && <LoadError message={`Could not load your ad account. ${error}`} onRetry={refresh} />}
      {!account && !error && <p className="sa-help">Loading your ad account…</p>}
      {notice && (
        <p className="sa-notice" role="status">
          {notice}
        </p>
      )}
      {account && !connected && (
        <p className="sa-banner">
          Not connected yet. Follow &quot;How to start&quot;, then paste your details in Setup.
        </p>
      )}
      {connected && !account.pageId && <p className="sa-banner">Almost ready: choose your Facebook Page in Setup.</p>}

      {account && (
        <>
          <div className="sa-tabs" role="tablist">
            {TABS.map(t => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                className={tab === t.id ? 'sa-tab active' : 'sa-tab'}
                onClick={() => {
                  setTab(t.id);
                  setNotice(null);
                }}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div role="tabpanel">
            {needsLogin && <p className="sa-banner">Connect your ad account in Setup first.</p>}
            {tab === 'campaigns' && connected && <CampaignsTab key={version} />}
            {tab === 'create' && connected && (
              <CreateAdTab
                key={version}
                currency={account.currency}
                hasPage={!!account.pageId}
                onCreated={() => {
                  setNotice(
                    'Ad created and paused. Press Start when you are ready. Meta reviews it before it shows (usually under 24 hours).',
                  );
                  setVersion(v => v + 1);
                  setTab('campaigns');
                }}
              />
            )}
            {tab === 'setup' && <SetupTab account={account} onChange={a => setAccount(a)} />}
            {tab === 'guide' && <GuideTab onGoToSetup={() => setTab('setup')} />}
          </div>
        </>
      )}
    </div>
  );
}
