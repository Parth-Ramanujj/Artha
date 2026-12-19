import { useCallback, useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Modal } from '../Modal';
import { useToast } from '../Toast';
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
        <div className="aw-tabs" role="tablist">
          {TABS.map(t => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              className={`aw-tab ${tab === t.id ? 'active' : ''}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      }
    >
      {tab === 'overview' && <OverviewPane partnerId={partner.id} agents={agents} />}
      {tab === 'hires' && <HiredTab partners={partners} agents={agents} plans={plans} partnerId={partner.id} />}
      {tab === 'activity' && <ActivityPane partnerId={partner.id} />}
      {tab === 'wallet' && <WalletPane partnerId={partner.id} />}
      {tab === 'customers' && <CustomersPane partnerId={partner.id} />}
    </Modal>
  );
}

function OverviewPane({ partnerId, agents }: { partnerId: string; agents: WorkforceAgent[] }) {
  const toast = useToast();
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
      .catch(err => {
        setFailed(errorText(err));
        toast.error('Could not load overview', errorText(err));
      });
  }, [partnerId, period, attempt, toast]);

  if (failed) {
    return (
      <div className="aw-filters">
        <span className="aw-bad">Could not load the overview: {failed}</span>
        <button className="btn btn-secondary" onClick={() => setAttempt(n => n + 1)}>
          Try again
        </button>
      </div>
    );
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
  const toast = useToast();
  const [page, setPage] = useState(0);
  // Other filters, other list: its first page, not the page number of the old one.
  const [shown, setShown] = useState(() => fetch);
  if (shown !== fetch) {
    setShown(() => fetch);
    setPage(0);
  }
  const [data, setData] = useState<Paged<T> | null>(null);
  const load = useCallback(() => {
    fetch(page * PAGE)
      .then(setData)
      .catch(err => toast.error('Could not load', errorText(err)));
  }, [fetch, page, toast]);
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
  return { data, pager };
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
  const { data, pager } = usePaged<WorkforceActivityRow>(fetch);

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
      {!data ? (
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
  const { data, pager } = usePaged<WalletTx>(fetch);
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

function CustomersPane({ partnerId }: { partnerId: string }) {
  const toast = useToast();
  const [rows, setRows] = useState<WorkforceCustomerRow[] | null>(null);
  const [filter, setFilter] = useState('');
  useEffect(() => {
    workforceApi
      .partnerCustomers(partnerId, { limit: 200 })
      .then(setRows)
      .catch(err => toast.error('Could not load customers', errorText(err)));
  }, [partnerId, toast]);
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
        <span className="aw-muted">{rows.length} customers</span>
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
    </div>
  );
}
