import { useEffect, useState } from 'react';
import { Pause, Play, RefreshCw } from 'lucide-react';
import { metaAdsApi } from '../../services/api';
import type { AdCampaign, AdCampaignList, AdDateRange } from '../../types/metaAds';
import { LoadError } from '../LoadError';
import { AdReviewList } from './AdReviewList';
import { budgetQuestion, parseBudget, startQuestion } from './budget';

const RANGES: Array<{ id: AdDateRange; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last_7d', label: 'Last 7 days' },
  { id: 'last_30d', label: 'Last 30 days' },
  { id: 'maximum', label: 'All time' },
];

const STATUS_LABEL: Record<string, string> = {
  ACTIVE: 'Running',
  PAUSED: 'Paused',
  CAMPAIGN_PAUSED: 'Paused',
  IN_PROCESS: 'Meta is reviewing',
  WITH_ISSUES: 'Has a problem',
  DISAPPROVED: 'Rejected by Meta',
  ARCHIVED: 'Archived',
  DELETED: 'Deleted',
};

export function CampaignsTab() {
  const [range, setRange] = useState<AdDateRange>('last_7d');
  // Shown only under its own period, and never kept for later: an old copy could show a budget that has changed.
  const [loaded, setLoaded] = useState<{ range: AdDateRange; list: AdCampaignList } | null>(null);
  const [reloads, setReloads] = useState(0);
  const [loadError, setLoadError] = useState<{ range: AdDateRange; message: string } | null>(null);
  const data = loaded?.range === range ? loaded.list : null;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = () => setReloads(n => n + 1);
  useEffect(() => {
    let stale = false;
    metaAdsApi
      .campaigns(range)
      .then(list => {
        if (stale) return;
        setLoaded({ range, list });
        setLoadError(null);
      })
      .catch((err: Error) => !stale && setLoadError({ range, message: err.message }));
    return () => {
      stale = true;
    };
  }, [range, reloads]);

  const money = (n: number | null) =>
    n === null
      ? '–'
      : new Intl.NumberFormat(undefined, {
          style: 'currency',
          currency: data?.currency ?? 'INR',
          minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
          maximumFractionDigits: 2,
        }).format(n);

  const act = async (id: string, action: () => Promise<unknown>) => {
    setBusy(id);
    setError(null);
    try {
      await action();
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(null);
    }
  };

  const toggle = (c: AdCampaign) => {
    const start = c.status !== 'ACTIVE';
    if (start && !window.confirm(startQuestion(c, money))) return;
    void act(c.id, () => metaAdsApi.setStatus(c.id, start ? 'ACTIVE' : 'PAUSED'));
  };

  const editBudget = (c: AdCampaign) => {
    if (c.dailyBudget === null) return;
    const input = window.prompt(`New daily budget for "${c.name}" (${data?.currency ?? ''})`, String(c.dailyBudget));
    if (input === null) return;
    const value = parseBudget(input);
    if (value === null) return setError('Enter the budget as a plain number of 1 or more, for example 500.');
    setError(null);
    if (value === c.dailyBudget) return;
    if (!window.confirm(budgetQuestion(c.name, c.dailyBudget, value, money))) return;
    void act(c.id, () => metaAdsApi.setBudget(c.id, value));
  };

  const t = data?.totals;
  return (
    <section aria-label="Campaigns">
      <div className="sa-toolbar">
        <label>
          Period{' '}
          <select className="input" value={range} onChange={e => setRange(e.target.value as AdDateRange)}>
            {RANGES.map(r => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            setError(null);
            load();
          }}
        >
          <RefreshCw size={14} /> Refresh
        </button>
      </div>
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {loadError?.range === range && (
        <LoadError message={`Could not load your campaigns. ${loadError.message}`} onRetry={load} />
      )}
      {!data && loadError?.range !== range && <p className="sa-help">Loading campaigns from Meta…</p>}

      {t && (
        <div className="sa-stats" aria-label="Totals">
          <Stat label="Spent" value={money(t.spend)} />
          <Stat label="People reached" value={t.reach.toLocaleString()} />
          <Stat label="Clicks" value={t.clicks.toLocaleString()} />
          <Stat label="WhatsApp chats" value={t.conversations.toLocaleString()} />
          <Stat label="Leads" value={t.leads.toLocaleString()} />
          <Stat label="Cost per chat" value={t.conversations ? money(t.spend / t.conversations) : '–'} />
        </div>
      )}

      {data && data.campaigns.length === 0 && (
        <p className="sa-banner">No campaigns yet. Create your first ad in the &quot;New ad&quot; tab.</p>
      )}
      {data && data.campaigns.length > 0 && (
        <div className="sa-table-wrap">
          <table className="sa-table">
            <thead>
              <tr>
                <th>Campaign</th>
                <th>Status</th>
                <th>Daily budget</th>
                <th>Spent</th>
                <th>Reach</th>
                <th>Clicks</th>
                <th>Chats / leads</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {data.campaigns.map(c => (
                <CampaignRow
                  key={c.id}
                  c={c}
                  money={money}
                  busy={busy === c.id}
                  open={openId === c.id}
                  onToggle={() => toggle(c)}
                  onBudget={() => editBudget(c)}
                  onOpen={() => setOpenId(openId === c.id ? null : c.id)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

interface RowProps {
  c: AdCampaign;
  money: (n: number | null) => string;
  busy: boolean;
  open: boolean;
  onToggle: () => void;
  onBudget: () => void;
  onOpen: () => void;
}

function CampaignRow({ c, money, busy, open, onToggle, onBudget, onOpen }: RowProps) {
  const running = c.status === 'ACTIVE';
  return (
    <>
      <tr>
        <td>{c.name}</td>
        <td>{STATUS_LABEL[c.effectiveStatus] ?? c.effectiveStatus}</td>
        <td>
          {c.dailyBudget !== null
            ? money(c.dailyBudget)
            : c.lifetimeBudget !== null
              ? `${money(c.lifetimeBudget)} total`
              : 'Per ad set'}
        </td>
        <td>{money(c.stats.spend)}</td>
        <td>{c.stats.reach.toLocaleString()}</td>
        <td>{c.stats.clicks.toLocaleString()}</td>
        <td>
          {c.stats.conversations} / {c.stats.leads}
        </td>
        <td className="sa-row-actions">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={onToggle}
            aria-label={running ? `Pause ${c.name}` : `Start ${c.name}`}
          >
            {running ? (
              <>
                <Pause size={14} /> Pause
              </>
            ) : (
              <>
                <Play size={14} /> Start
              </>
            )}
          </button>
          {c.dailyBudget !== null && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={onBudget}
              aria-label={`Change budget of ${c.name}`}
            >
              Budget
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            aria-expanded={open}
            aria-label={`Ads in ${c.name}`}
            onClick={onOpen}
          >
            Ads
          </button>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={8}>
            <AdReviewList campaignId={c.id} />
          </td>
        </tr>
      )}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="sa-stat">
      <span className="sa-stat-value">{value}</span>
      <span className="sa-stat-label">{label}</span>
    </div>
  );
}
