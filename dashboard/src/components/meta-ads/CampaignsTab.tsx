import { useCallback, useEffect, useState } from 'react';
import { Pause, Play, RefreshCw } from 'lucide-react';
import { metaAdsApi } from '../../services/api';
import type { AdCampaign, AdCampaignList, AdDateRange } from '../../types/metaAds';
import { AdReviewList } from './AdReviewList';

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
  const [data, setData] = useState<AdCampaignList | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    metaAdsApi
      .campaigns(range)
      .then(setData)
      .catch((err: Error) => setError(err.message));
  }, [range]);
  useEffect(load, [load]);

  const money = (n: number | null) =>
    n === null
      ? '–'
      : new Intl.NumberFormat(undefined, {
          style: 'currency',
          currency: data?.currency ?? 'INR',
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
    if (start && !window.confirm(`Start "${c.name}"? Meta will begin spending up to ${money(c.dailyBudget)} per day.`))
      return;
    void act(c.id, () => metaAdsApi.setStatus(c.id, start ? 'ACTIVE' : 'PAUSED'));
  };

  const editBudget = (c: AdCampaign) => {
    const input = window.prompt(
      `New daily budget for "${c.name}" (${data?.currency ?? ''})`,
      String(c.dailyBudget ?? ''),
    );
    if (input === null) return;
    const value = Number(input.replace(/,/g, ''));
    if (!Number.isFinite(value) || value <= 0) return setError('Enter a budget greater than 0, for example 500');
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
        <button type="button" className="btn btn-secondary" onClick={load}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {!data && !error && <p className="sa-help">Loading campaigns from Meta…</p>}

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
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={onBudget}>
              Budget
            </button>
          )}
          <button type="button" className="btn btn-secondary" aria-expanded={open} onClick={onOpen}>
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
