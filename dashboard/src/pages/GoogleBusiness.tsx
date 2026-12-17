import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useMt } from '../i18n/marketing';
import type { Mt } from '../i18n/plainMt';
import { googleBusinessApi } from '../services/api';
import type { GbpOverview } from '../types/googleBusiness';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { PageHeader } from '../components/PageHeader';
import { LoadError } from '../components/LoadError';
import { PageTabs } from '../components/growth/PageTabs';
import { ReviewsTab } from '../components/google-business/ReviewsTab';
import { RequestReviewsTab } from '../components/google-business/RequestReviewsTab';
import { PostsTab } from '../components/google-business/PostsTab';
import { SettingsTab } from '../components/google-business/SettingsTab';
import './SalesAgent.css';

type TabId = 'reviews' | 'requests' | 'posts' | 'settings';
const tabs = (mt: Mt): Array<{ id: TabId; label: string }> => [
  { id: 'reviews', label: mt('Reviews') },
  { id: 'requests', label: mt('Ask for reviews') },
  { id: 'posts', label: mt('Posts') },
  { id: 'settings', label: mt('Settings') },
];

export function GoogleBusiness() {
  const mt = useMt();
  useDocumentTitle('Google Business');
  const [tab, setTab] = useState<TabId>('reviews');
  const [overview, setOverview] = useState<GbpOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);

  const refresh = useCallback(() => {
    googleBusinessApi
      .overview()
      .then(o => {
        setOverview(o);
        setLoadError(null);
        if (!o.connected || !o.locations.length) setTab(t => (t === 'reviews' ? 'settings' : t));
      })
      .catch((err: Error) => setLoadError(err.message));
  }, []);
  useEffect(refresh, [refresh]);

  const sync = async () => {
    setBusy(true);
    setError(null);
    try {
      const s = await googleBusinessApi.sync();
      const numbers = {
        fetched: s.fetched,
        newReviews: s.newReviews,
        drafted: s.drafted,
        published: s.published,
        alerted: s.alerted,
      };
      setNotice(
        s.errors.length
          ? mt(
              'Synced: {{fetched}} checked, {{newReviews}} new, {{drafted}} drafted, {{published}} auto-replied, {{alerted}} alerts. Problems: {{problems}}',
              { ...numbers, problems: s.errors.join('; ') },
            )
          : mt(
              'Synced: {{fetched}} checked, {{newReviews}} new, {{drafted}} drafted, {{published}} auto-replied, {{alerted}} alerts',
              numbers,
            ),
      );
      setVersion(v => v + 1);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : mt('Sync failed'));
    } finally {
      setBusy(false);
    }
  };

  const o = overview;
  const stars = (o?.byStars ?? []).map((n, i) => `${i + 1}★ ${n}`).join(' · ');
  const ready = !!o?.connected && !!o.locations.length;
  return (
    <div className="sa-page marketing-page">
      <PageHeader
        title="Google Business"
        subtitle={mt(
          'Reply to Google reviews with AI, get alerts for low ratings, ask customers for reviews and publish posts',
        )}
        actions={
          <button className="btn btn-primary" disabled={busy || !ready} onClick={() => void sync()}>
            <RefreshCw size={14} /> {busy ? mt('Syncing…') : mt('Sync reviews now')}
          </button>
        }
      />

      {loadError !== null && (
        <LoadError
          message={mt('Could not load your Google Business overview: {{reason}}', { reason: loadError })}
          onRetry={refresh}
        />
      )}
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="sa-notice" role="status">
          {notice}
        </p>
      )}

      {o && ready && (
        <section className="sa-stats" aria-label={mt('Review stats')}>
          <Stat label={mt('Average rating')} value={o.average ? `${o.average} ★` : '–'} />
          <Stat label={mt('Reviews')} value={o.total} />
          <Stat label={mt('Last 30 days')} value={o.last30Days} />
          <Stat label={mt('Waiting for you')} value={o.waiting} tone={o.waiting ? 'warn' : 'muted'} />
          <Stat label={mt('Unanswered')} value={o.unanswered} tone={o.unanswered ? 'warn' : 'muted'} />
          <Stat label={mt('Response rate')} value={`${o.responseRate}%`} />
          <Stat label={mt('Auto-replied')} value={o.autoReplied} />
          <Stat
            label={mt('Avg reply time')}
            value={o.avgResponseHours === null ? '–' : mt('{{n}} h', { n: o.avgResponseHours })}
          />
          <Stat label={mt('Sync')} value={o.enabled ? mt('On') : mt('Off')} tone={o.enabled ? 'ok' : 'muted'} />
        </section>
      )}
      {o && ready && o.total > 0 && (
        <p className="sa-help">
          {o.lastSyncAt
            ? mt('Stars: {{stars}} · last sync {{time}}', { stars, time: new Date(o.lastSyncAt).toLocaleString() })
            : mt('Stars: {{stars}}', { stars })}
        </p>
      )}
      {o?.lastError && (
        <p className="sa-banner">{mt('Last sync had problems: {{problems}}', { problems: o.lastError })}</p>
      )}
      {o && !ready && (
        <p className="sa-banner">
          {mt('Start in Settings: connect your Google Business Profile account and pick the locations to manage.')}
        </p>
      )}

      <PageTabs tabs={tabs(mt)} value={tab} onChange={setTab} label="Google Business" />

      <div role="tabpanel" id="page-panel" aria-labelledby={`tab-${tab}`}>
        {tab === 'reviews' && <ReviewsTab key={version} locations={o?.locations ?? []} onChange={refresh} />}
        {!o && !loadError && (tab === 'requests' || tab === 'posts') && <p className="sa-help">{mt('Loading…')}</p>}
        {o && tab === 'requests' && <RequestReviewsTab locations={o.locations} />}
        {o && tab === 'posts' && <PostsTab locations={o.locations} />}
        {tab === 'settings' && <SettingsTab onChange={refresh} />}
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: 'ok' | 'warn' | 'muted' }) {
  return (
    <div className={`sa-stat ${tone ?? ''}`}>
      <span className="sa-stat-value">{value}</span>
      <span className="sa-stat-label">{label}</span>
    </div>
  );
}
