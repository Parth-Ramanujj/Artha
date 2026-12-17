import { useCallback, useState } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { socialAutomationApi } from '../../services/api';
import type { InsightMetrics, SocialAccount } from '../../types/socialAutomation';
import { LoadError } from '../LoadError';
import { InstagramReports } from './InstagramReports';
import { errText } from './socialLogic';
import { useLoad } from './useLoad';

const COLUMNS: { key: string; label: string }[] = [
  { key: 'reach', label: 'Reach' },
  { key: 'views', label: 'Views' },
  { key: 'likes', label: 'Likes' },
  { key: 'comments', label: 'Comments' },
  { key: 'shares', label: 'Shares' },
  { key: 'saved', label: 'Saves' },
  { key: 'follows', label: 'Follows' },
];

/** "—" means Meta has no number (not available for this type, or not counted yet); never shown as 0. */
const show = (m: InsightMetrics, key: string): string => {
  const v = m[key];
  return typeof v === 'number' ? v.toLocaleString() : '—';
};

/** Followers per day and insights per post for one Instagram account. */
export function InstagramAnalytics({ accounts }: { accounts: SocialAccount[] }) {
  const instagram = accounts.filter(a => a.platform === 'instagram');
  const [accountId, setAccountId] = useState(instagram[0]?.id ?? '');
  if (!instagram.length) {
    return <div className="sa-panel">Connect an Instagram account to see its analytics.</div>;
  }
  return <AccountAnalytics key={accountId} instagram={instagram} accountId={accountId} onAccount={setAccountId} />;
}

/** One account's numbers; keyed by account, so they never show under another account's name. */
function AccountAnalytics({
  instagram,
  accountId,
  onAccount,
}: {
  instagram: SocialAccount[];
  accountId: string;
  onAccount: (id: string) => void;
}) {
  const {
    data: report,
    error: loadError,
    reload,
  } = useLoad(
    useCallback(() => socialAutomationApi.analytics(accountId), [accountId]),
    'Could not load analytics',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setBusy(true);
    setError(null);
    try {
      await socialAutomationApi.refreshAnalytics(accountId);
      await reload();
    } catch (err) {
      setError(errText(err, 'Refresh failed'));
    } finally {
      setBusy(false);
    }
  };

  const followers = (report?.days ?? []).filter(d => typeof d.followersCount === 'number');
  const first = followers[0]?.followersCount ?? null;
  const last = followers.at(-1)?.followersCount ?? null;
  const rates = (report?.posts ?? []).map(p => p.engagementRate).filter((r): r is number => r !== null);
  const avgRate = rates.length ? (rates.reduce((a, b) => a + b, 0) / rates.length).toFixed(2) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <div className="sa-panel" style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
        {instagram.length > 1 && (
          <select value={accountId} onChange={e => onAccount(e.target.value)} aria-label="Instagram account">
            {instagram.map(a => (
              <option key={a.id} value={a.id}>
                {a.accountName}
              </option>
            ))}
          </select>
        )}
        <button className="btn btn-secondary" onClick={() => void refresh()} disabled={busy}>
          <RefreshCw size={14} /> {busy ? 'Fetching from Instagram…' : 'Refresh now'}
        </button>
        <span className="sa-help">
          Updates by itself once a day (stories every hour). Meta's numbers can be up to 48 hours late.
        </span>
      </div>
      {error && (
        <div className="sa-panel sa-help" role="alert" style={{ color: 'var(--danger, #ef4444)' }}>
          {error}
        </div>
      )}

      {loadError && <LoadError message={loadError} onRetry={() => void reload()} />}

      <section className="sa-stats" aria-label="Instagram summary">
        <div className="sa-stat">
          <span className="sa-stat-value">{last?.toLocaleString() ?? '—'}</span>
          <span className="sa-stat-label">Followers</span>
        </div>
        <div className="sa-stat">
          <span className="sa-stat-value">
            {first !== null && last !== null
              ? `${last - first >= 0 ? '+' : ''}${(last - first).toLocaleString()}`
              : '—'}
          </span>
          <span className="sa-stat-label">Follower change ({followers.length} days)</span>
        </div>
        <div className="sa-stat">
          <span className="sa-stat-value">{report?.posts.length ?? '—'}</span>
          <span className="sa-stat-label">Posts tracked</span>
        </div>
        <div className="sa-stat">
          <span className="sa-stat-value">{avgRate ? `${avgRate}%` : '—'}</span>
          <span className="sa-stat-label">Avg. engagement rate</span>
        </div>
      </section>

      <div className="sa-panel">
        <h3 style={{ margin: 0, fontSize: '1rem' }}>Followers per day</h3>
        {followers.length < 2 ? (
          <p className="sa-help">{report ? 'The chart appears after two days of data.' : 'Not loaded yet.'}</p>
        ) : (
          <div style={{ height: 240, marginTop: '0.5rem' }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={followers} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 12, fill: 'var(--text-secondary)' }} />
                <YAxis
                  allowDecimals={false}
                  domain={['auto', 'auto']}
                  tick={{ fontSize: 12, fill: 'var(--text-secondary)' }}
                />
                <Tooltip formatter={v => [Number(v).toLocaleString(), 'Followers']} />
                <Line
                  type="monotone"
                  dataKey="followersCount"
                  stroke="var(--primary, #3b82f6)"
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      <InstagramReports accountId={accountId} />

      <div className="sa-panel">
        <h3 style={{ margin: 0, fontSize: '1rem' }}>Posts, reels and stories</h3>
        <p className="sa-help">
          Engagement rate = interactions ÷ reach. "—" means Meta has no number for it (Reels have no Follows).
        </p>
        <div style={{ overflowX: 'auto' }}>
          <table className="social-table">
            <thead>
              <tr>
                <th>Post</th>
                <th>Date</th>
                {COLUMNS.map(c => (
                  <th key={c.key}>{c.label}</th>
                ))}
                <th>Eng. rate</th>
              </tr>
            </thead>
            <tbody>
              {(report?.posts ?? []).map(p => (
                <tr key={p.mediaId}>
                  <td style={{ maxWidth: 260 }}>
                    <span className="sa-chip">{p.productType}</span>{' '}
                    {p.permalink ? (
                      <a href={p.permalink} target="_blank" rel="noreferrer">
                        {(p.caption || 'Open').slice(0, 60)} <ExternalLink size={11} />
                      </a>
                    ) : (
                      (p.caption || '').slice(0, 60)
                    )}
                    {p.insightsError && <div className="sa-help">{p.insightsError}</div>}
                  </td>
                  <td>{new Date(p.postedAt).toLocaleDateString()}</td>
                  {COLUMNS.map(c => (
                    <td key={c.key}>{show(p.metrics, c.key)}</td>
                  ))}
                  <td>{p.engagementRate !== null ? `${p.engagementRate}%` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {report?.posts.length === 0 && <p className="sa-help">No posts yet. Press "Refresh now" to fetch them.</p>}
        </div>
      </div>
    </div>
  );
}
