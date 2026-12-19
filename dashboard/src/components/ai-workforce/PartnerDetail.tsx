import { useCallback, useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Modal } from '../Modal';
import {
  workforceApi,
  type Paged,
  type WalletTx,
  type WorkforceActivityRow,
  type WorkforceCustomerRow,
  type WorkforceOverview,
  type WorkforcePartnerRow,
} from '../../services/api';
import { inr, type WorkforceAgent, type WorkforcePlan } from './agents';
import { HiredTab } from './HiredTab';
import { LoadError } from '../LoadError';
import { PageTabs } from '../growth/PageTabs';

interface PartnerDetailProps {
  partner: WorkforcePartnerRow;
  partners: WorkforcePartnerRow[];
  agents: WorkforceAgent[];
  plans: WorkforcePlan[];
  onClose: () => void;
}

type Tab = 'overview' | 'hires' | 'activity' | 'wallet' | 'customers';
const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'hires', label: 'Hires' },
  { id: 'activity', label: 'Activity' },
  { id: 'wallet', label: 'Wallet' },
  { id: 'customers', label: 'Customers' },
];
const PAGE = 25;
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

/** Everything about one partner: numbers, hires, API activity, wallet and customers. */
export function PartnerDetail({ partner, partners, agents, plans, onClose }: PartnerDetailProps) {
  const [tab, setTab] = useState<Tab>('overview');
  return (
    <Modal
      onClose={onClose}
      title={`Partner — ${partner.name}`}
      className="aw-detail-modal"
      subheader={
        <PageTabs tabs={TABS} value={tab} onChange={setTab} label="Partner" prefix="aw" panelId="partner-panel" />
      }
    >
      <div role="tabpanel" id="partner-panel" aria-labelledby={`tab-${tab}`}>
        {tab === 'overview' && <OverviewPane partnerId={partner.id} agents={agents} />}
        {tab === 'hires' && <HiredTab partners={partners} agents={agents} plans={plans} partnerId={partner.id} />}
        {tab === 'activity' && <ActivityPane partnerId={partner.id} />}
        {tab === 'wallet' && <WalletPane partnerId={partner.id} />}
        {tab === 'customers' && <CustomersPane partner={partner} />}
      </div>
    </Modal>
  );
}

function OverviewPane({ partnerId, agents }: { partnerId: string; agents: WorkforceAgent[] }) {
  const [period, setPeriod] = useState<'7d' | '30d' | '90d'>('30d');
  const [o, setO] = useState<WorkforceOverview | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setO(null);
    setFailed(null);
    workforceApi
      .partnerOverview(partnerId, period)
      .then(setO)
      .catch(err => setFailed(errorText(err)));
  }, [partnerId, period, attempt]);

  if (failed) {
    return <LoadError message={`Could not load the overview: ${failed}`} onRetry={() => setAttempt(n => n + 1)} />;
  }
  if (!o) return <p className="aw-muted">Loading…</p>;
  const tiles: [string, string | number, string?][] = [
    ['Customers', `${o.customers} / ${o.partner.maxCustomers}`],
    ['Active hires', o.hires.active, `${o.hires.expired} expired · ${o.hires.stopped} stopped`],
    ['New hires', o.hires.new, `last ${period}`],
    ['Wallet', inr(o.walletBalance)],
    ['Spent on hires', inr(o.spent), `last ${period}`],
    ['Topped up', inr(o.credited), `last ${period}`],
    ['API changes', o.requests, `${o.errors} errors · last ${period}`],
    ['API calls (all time)', o.lifetimeApiCalls, o.lastUsedAt ? `last ${when(o.lastUsedAt)}` : 'never used'],
  ];
  return (
    <div className="aw-overview">
      <div className="aw-filters">
        <select aria-label="Period" value={period} onChange={e => setPeriod(e.target.value as typeof period)}>
          <option value="7d">Last 7 days</option>
          <option value="30d">Last 30 days</option>
          <option value="90d">Last 90 days</option>
        </select>
        {!o.partner.isActive && <span className="aw-status aw-status-off">Paused</span>}
      </div>
      <div className="aw-kpis">
        {tiles.map(([label, value, hint]) => (
          <div key={label} className="aw-kpi">
            <span className="aw-muted">{label}</span>
            <strong>{value}</strong>
            {hint && <small className="aw-muted">{hint}</small>}
          </div>
        ))}
      </div>
      <h4>Hires per day</h4>
      <ResponsiveContainer width="100%" height={200}>
        <BarChart data={o.hiresPerDay}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
          <XAxis dataKey="day" tickFormatter={d => String(d).slice(5)} fontSize={11} />
          <YAxis allowDecimals={false} fontSize={11} width={30} />
          <Tooltip />
          <Bar dataKey="hires" name="Hires" fill="var(--primary, #22c55e)" radius={[4, 4, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
      <h4>Active agents</h4>
      {o.activeByAgent.length === 0 ? (
        <p className="aw-muted">None right now.</p>
      ) : (
        <ul className="aw-agent-counts">
          {o.activeByAgent.map(r => {
            const a = agents.find(x => x.id === r.agentId);
            return (
              <li key={r.agentId}>
                {a ? `${a.emoji} ${a.name}` : r.agentId} <strong>{r.hires}</strong>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Shared paging for the list panes. */
function usePaged<T>(fetch: (offset: number) => Promise<Paged<T>>) {
  const [page, setPage] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  // Other filters, other list: its first page, not the page number of the old one.
  const [shown, setShown] = useState(() => fetch);
  if (shown !== fetch) {
    setShown(() => fetch);
    setPage(0);
  }
  const [data, setData] = useState<Paged<T> | null>(null);
  const load = useCallback(() => {
    setFailed(null);
    fetch(page * PAGE)
      .then(setData)
      .catch(err => {
        setData(null); // not the rows of other filters
        setFailed(errorText(err));
      });
  }, [fetch, page]);
  useEffect(load, [load]);
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE)) : 1;
  const pager =
    data && data.total > PAGE ? (
      <div className="aw-pager">
        <button className="btn btn-secondary" disabled={page === 0} onClick={() => setPage(p => p - 1)}>
          Previous
        </button>
        <span className="aw-muted">
          Page {page + 1} of {pages} · {data.total}
        </span>
        <button className="btn btn-secondary" disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)}>
          Next
        </button>
      </div>
    ) : null;
  const error = failed && <LoadError message={`Could not load: ${failed}`} onRetry={load} />;
  return { data, pager, error };
}

function ActivityPane({ partnerId }: { partnerId: string }) {
  const [severity, setSeverity] = useState('');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);
  const fetch = useCallback(
    (offset: number) =>
      workforceApi.partnerActivity(partnerId, {
        severity: severity || undefined,
        q: q || undefined,
        from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined,
        limit: PAGE,
        offset,
      }),
    [partnerId, severity, q, from],
  );
  const { data, pager, error } = usePaged<WorkforceActivityRow>(fetch);

  return (
    <div>
      <div className="aw-filters">
        <input
          className="input"
          placeholder="Path contains, e.g. hires"
          aria-label="Path contains"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <select aria-label="Severity" value={severity} onChange={e => setSeverity(e.target.value)}>
          <option value="">All</option>
          <option value="info">Info</option>
          <option value="warn">Warnings</option>
          <option value="error">Errors</option>
        </select>
        <label className="aw-inline">
          From
          <input className="input input-sm" type="date" value={from} onChange={e => setFrom(e.target.value)} />
        </label>
      </div>
      <p className="aw-muted">
        Every change (hire, renew, stop, customer added…) and every failed call made with this partner's keys and the
        agent keys it hired. Successful reads are counted, not listed.
      </p>
      {error ? (
        error
      ) : !data ? (
        <p className="aw-muted">Loading…</p>
      ) : data.items.length === 0 ? (
        <p className="aw-muted">No activity matches.</p>
      ) : (
        <div className="aw-table-wrap">
          <table className="aw-table">
            <thead>
              <tr>
                <th>When</th>
                <th>Key</th>
                <th>Request</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map(r => (
                <tr key={r.id}>
                  <td>{when(r.createdAt)}</td>
                  <td>{r.apiKeyName ?? '—'}</td>
                  <td>
                    {r.method && r.path ? (
                      <code>
                        {r.method} {r.path}
                      </code>
                    ) : (
                      r.action
                    )}
                  </td>
                  <td>
                    <span className={`aw-status aw-status-${r.severity === 'info' ? 'ok' : 'off'}`}>
                      {r.statusCode ?? r.severity}
                    </span>
                    {r.durationMs != null && <span className="aw-muted"> {r.durationMs} ms</span>}
                    {r.error && <div className="aw-bad">{r.error}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pager}
    </div>
  );
}

function WalletPane({ partnerId }: { partnerId: string }) {
  const fetch = useCallback(
    (offset: number) => workforceApi.partnerLedger(partnerId, { limit: PAGE, offset }),
    [partnerId],
  );
  const { data, pager, error } = usePaged<WalletTx>(fetch);
  if (error) return error;
  if (!data) return <p className="aw-muted">Loading…</p>;
  if (!data.items.length) return <p className="aw-muted">No wallet movements yet.</p>;
  return (
    <div>
      <div className="aw-table-wrap">
        <table className="aw-table">
          <thead>
            <tr>
              <th>When</th>
              <th>What</th>
              <th>Amount</th>
              <th>Balance after</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map(t => (
              <tr key={t.id}>
                <td>{when(t.createdAt)}</td>
                <td>{t.description}</td>
                <td className={t.amountPaise < 0 ? 'aw-bad' : 'aw-good'}>{inr(t.amountPaise / 100)}</td>
                <td>{t.balanceAfterPaise == null ? '—' : inr(t.balanceAfterPaise / 100)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pager}
    </div>
  );
}

const CUSTOMERS_PAGE = 200;

function CustomersPane({ partner }: { partner: WorkforcePartnerRow }) {
  const [rows, setRows] = useState<WorkforceCustomerRow[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const load = useCallback(
    (offset: number) => {
      setFailed(null);
      workforceApi
        .partnerCustomers(partner.id, { limit: CUSTOMERS_PAGE, offset })
        .then(more => setRows(r => (offset && r ? [...r, ...more] : more)))
        .catch(err => setFailed(errorText(err)));
    },
    [partner.id],
  );
  useEffect(() => load(0), [load]);
  const error = failed && (
    <LoadError message={`Could not load customers: ${failed}`} onRetry={() => load(rows?.length ?? 0)} />
  );
  if (!rows && error) return error;
  if (!rows) return <p className="aw-muted">Loading…</p>;
  const f = filter.trim().toLowerCase();
  const shown = f
    ? rows.filter(r => r.name.toLowerCase().includes(f) || (r.externalId ?? '').toLowerCase().includes(f))
    : rows;
  return (
    <div>
      <div className="aw-filters">
        <input
          className="input"
          placeholder="Name or their id"
          aria-label="Filter customers"
          value={filter}
          onChange={e => setFilter(e.target.value)}
        />
        <span className="aw-muted">
          {rows.length < partner.customerCount
            ? `newest ${rows.length} of ${partner.customerCount} customers`
            : `${rows.length} customers`}
        </span>
      </div>
      <div className="aw-table-wrap">
        <table className="aw-table">
          <thead>
            <tr>
              <th>Customer</th>
              <th>Partner's id</th>
              <th>Added</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(c => (
              <tr key={c.businessId}>
                <td>{c.name}</td>
                <td>{c.externalId ?? '—'}</td>
                <td>{new Date(c.createdAt).toLocaleDateString('en-IN')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error}
      {!error && rows.length < partner.customerCount && (
        <button className="btn btn-secondary" onClick={() => load(rows.length)}>
          Load more
        </button>
      )}
    </div>
  );
}
