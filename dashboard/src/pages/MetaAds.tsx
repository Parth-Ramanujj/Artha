import { useCallback, useEffect, useState } from 'react';
import { useMt } from '../i18n/marketing';
import type { Mt } from '../i18n/plainMt';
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

type TabId = 'campaigns' | 'create' | 'setup' | 'guide';
const tabs = (mt: Mt): Array<{ id: TabId; label: string }> => [
  { id: 'campaigns', label: mt('Campaigns') },
  { id: 'create', label: mt('New ad') },
  { id: 'setup', label: mt('Setup') },
  { id: 'guide', label: mt('How to start') },
];

/** Run Facebook, Instagram and WhatsApp ads from the dashboard. */
export function MetaAds() {
  const mt = useMt();
  useDocumentTitle(mt('Meta Ads'));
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
    <div className="sa-page marketing-page">
      <PageHeader
        title={mt('Meta Ads')}
        subtitle={mt('Create, start, pause and track ads on Facebook, Instagram and WhatsApp')}
      />
      {error && (
        <LoadError message={mt('Could not load your ad account. {{reason}}', { reason: error })} onRetry={refresh} />
      )}
      {!account && !error && <p className="sa-help">{mt('Loading your ad account…')}</p>}
      {notice && (
        <p className="sa-notice" role="status">
          {notice}
        </p>
      )}
      {account && !connected && (
        <p className="sa-banner">{mt('Not connected yet. Follow "How to start", then paste your details in Setup.')}</p>
      )}
      {connected && !account.pageId && (
        <p className="sa-banner">{mt('Almost ready: choose your Facebook Page in Setup.')}</p>
      )}

      {account && (
        <>
          <div className="sa-tabs" role="tablist">
            {tabs(mt).map(t => (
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
            {needsLogin && <p className="sa-banner">{mt('Connect your ad account in Setup first.')}</p>}
            {tab === 'campaigns' && connected && <CampaignsTab key={version} />}
            {tab === 'create' && connected && (
              <CreateAdTab
                key={version}
                currency={account.currency}
                hasPage={!!account.pageId}
                onCreated={() => {
                  setNotice(
                    mt(
                      'Ad created and paused. Press Start when you are ready. Meta reviews it before it shows (usually under 24 hours).',
                    ),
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
