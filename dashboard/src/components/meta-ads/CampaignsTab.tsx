import { useEffect, useState } from 'react';
import { Pause, Play, RefreshCw } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import type { Mt } from '../../i18n/plainMt';
import { metaAdsApi } from '../../services/api';
import type { AdCampaign, AdCampaignList, AdDateRange } from '../../types/metaAds';
import { LoadError } from '../LoadError';
import { AdReviewList } from './AdReviewList';
import { budgetQuestion, parseBudget, startQuestion } from './budget';

const ranges = (mt: Mt): Array<{ id: AdDateRange; label: string }> => [
  { id: 'today', label: mt('Today') },
  { id: 'yesterday', label: mt('Yesterday') },
  { id: 'last_7d', label: mt('Last 7 days') },
  { id: 'last_30d', label: mt('Last 30 days') },
  { id: 'maximum', label: mt('All time') },
];

const statusLabels = (mt: Mt): Record<string, string> => ({
  ACTIVE: mt('Running'),
  PAUSED: mt('Paused'),
  CAMPAIGN_PAUSED: mt('Paused'),
  IN_PROCESS: mt('Meta is reviewing'),
  WITH_ISSUES: mt('Has a problem'),
  DISAPPROVED: mt('Rejected by Meta'),
  ARCHIVED: mt('Archived'),
  DELETED: mt('Deleted'),
});

export function CampaignsTab() {
  const mt = useMt();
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
      setError(err instanceof Error ? err.message : mt('Something went wrong'));
    } finally {
      setBusy(null);
    }
  };

  const toggle = (c: AdCampaign) => {
    const start = c.status !== 'ACTIVE';
    if (start && !window.confirm(startQuestion(c, money, mt))) return;
    void act(c.id, () => metaAdsApi.setStatus(c.id, start ? 'ACTIVE' : 'PAUSED'));
  };

  const editBudget = (c: AdCampaign) => {
    if (c.dailyBudget === null) return;
    const input = window.prompt(
      mt('New daily budget for "{{name}}" ({{currency}})', { name: c.name, currency: data?.currency ?? '' }),
      String(c.dailyBudget),
    );
    if (input === null) return;
    const value = parseBudget(input);
    if (value === null) return setError(mt('Enter the budget as a plain number of 1 or more, for example 500.'));
    setError(null);
    if (value === c.dailyBudget) return;
    if (!window.confirm(budgetQuestion(c.name, c.dailyBudget, value, money, mt))) return;
    void act(c.id, () => metaAdsApi.setBudget(c.id, value));
  };

  const t = data?.totals;
  return (
    <section aria-label={mt('Campaigns')}>
      <div className="sa-toolbar">
        <label>
          {mt('Period')}{' '}
          <select className="input" value={range} onChange={e => setRange(e.target.value as AdDateRange)}>
            {ranges(mt).map(r => (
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
          <RefreshCw size={14} /> {mt('Refresh')}
        </button>
      </div>
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {loadError?.range === range && (
        <LoadError
          message={mt('Could not load your campaigns. {{reason}}', { reason: loadError.message })}
          onRetry={load}
        />
      )}
      {!data && loadError?.range !== range && <p className="sa-help">{mt('Loading campaigns from Meta…')}</p>}

      {t && (
        <div className="sa-stats" aria-label={mt('Totals')}>
          <Stat label={mt('Spent')} value={money(t.spend)} />
          <Stat label={mt('People reached')} value={t.reach.toLocaleString()} />
          <Stat label={mt('Clicks')} value={t.clicks.toLocaleString()} />
          <Stat label={mt('WhatsApp chats')} value={t.conversations.toLocaleString()} />
          <Stat label={mt('Leads')} value={t.leads.toLocaleString()} />
          <Stat label={mt('Cost per chat')} value={t.conversations ? money(t.spend / t.conversations) : '–'} />
        </div>
      )}

      {data && data.campaigns.length === 0 && (
        <p className="sa-banner">{mt('No campaigns yet. Create your first ad in the "New ad" tab.')}</p>
      )}
      {data && data.campaigns.length > 0 && (
        <div className="sa-table-wrap">
          <table className="sa-table">
            <thead>
              <tr>
                <th>{mt('Campaign')}</th>
                <th>{mt('Status')}</th>
                <th>{mt('Daily budget')}</th>
                <th>{mt('Spent')}</th>
                <th>{mt('Reach')}</th>
                <th>{mt('Clicks')}</th>
                <th>{mt('Chats / leads')}</th>
                <th>{mt('Actions')}</th>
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
  const mt = useMt();
  const running = c.status === 'ACTIVE';
  return (
    <>
      <tr>
        <td>{c.name}</td>
        <td>{statusLabels(mt)[c.effectiveStatus] ?? c.effectiveStatus}</td>
        <td>
          {c.dailyBudget !== null
            ? money(c.dailyBudget)
            : c.lifetimeBudget !== null
              ? mt('{{amount}} total', { amount: money(c.lifetimeBudget) })
              : mt('Per ad set')}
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
            aria-label={running ? mt('Pause {{name}}', { name: c.name }) : mt('Start {{name}}', { name: c.name })}
          >
            {running ? (
              <>
                <Pause size={14} /> {mt('Pause')}
              </>
            ) : (
              <>
                <Play size={14} /> {mt('Start')}
              </>
            )}
          </button>
          {c.dailyBudget !== null && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={onBudget}
              aria-label={mt('Change budget of {{name}}', { name: c.name })}
            >
              {mt('Budget')}
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            aria-expanded={open}
            aria-label={mt('Ads in {{name}}', { name: c.name })}
            onClick={onOpen}
          >
            {mt('Ads')}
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
