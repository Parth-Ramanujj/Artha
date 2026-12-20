import { useCallback, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { Modal } from '../Modal';
import { useToast } from '../Toast';
import {
  workforceApi,
  type WorkforceHireQuery,
  type WorkforceHireRow,
  type WorkforcePartnerRow,
  type WorkforceUsage,
} from '../../services/api';
import { inr, planLabel, type Caps, type WorkforceAgent, type WorkforcePlan } from './agents';
import { LoadError } from '../LoadError';
import { CapInputs } from './CapInputs';
import { KeyDialog } from './KeyDialog';
import { escapeCsvCell } from '../../utils/csv';

interface HiredTabProps {
  partners: WorkforcePartnerRow[];
  agents: WorkforceAgent[];
  plans: WorkforcePlan[];
  /** Show only this partner's hires (the partner detail panel). */
  partnerId?: string;
  /** Bump to reload, e.g. after a hire was made elsewhere on the page. */
  reloadKey?: number;
}

const PAGE = 25;
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** The day for a date box, in the viewer's own time zone as saveEdit reads it back. */
const dateInput = (iso: string) => new Date(iso).toLocaleDateString('en-CA');
const STATUS_LABEL = { active: 'Active', expired: 'Expired', stopped: 'Stopped' } as const;
const SOURCE_LABEL = { purchase: 'Bought', growth_plan: 'Growth plan', admin: 'Assigned', direct: 'Direct' } as const;
const LIMIT_LABEL: Record<string, string> = {
  aiReplies: 'AI replies this cycle',
  posts: 'Posts this cycle',
  dailyLeads: 'Leads today',
  cycleLeads: 'Leads this cycle',
  callMinutes: 'Call minutes this cycle',
};

/** Hires, searchable and paged on the server. Renew, edit or stop; the agent's API key follows each change. */
export function HiredTab({ partners, agents, plans, partnerId, reloadKey }: HiredTabProps) {
  const toast = useToast();
  const [query, setQuery] = useState<WorkforceHireQuery>({ partnerId });
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [data, setData] = useState<{ items: WorkforceHireRow[]; total: number } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<WorkforceHireRow | null>(null);
  const [editPrice, setEditPrice] = useState(0);
  const [editEnd, setEditEnd] = useState('');
  const [editCaps, setEditCaps] = useState<Caps>({});
  const [usage, setUsage] = useState<{ hire: WorkforceHireRow; data: WorkforceUsage | null } | null>(null);

  const [failed, setFailed] = useState<string | null>(null);

  const load = useCallback(() => {
    setFailed(null);
    workforceApi
      .hires({ ...query, limit: PAGE, offset: page * PAGE })
      .then(setData)
      .catch(err => {
        setData(null); // not the rows of other filters
        setFailed(errorText(err));
      });
  }, [query, page]);

  useEffect(load, [load, reloadKey]);

  // Search as you type, after a short pause.
  useEffect(() => {
    const t = setTimeout(() => {
      setPage(0);
      setQuery(q => ({ ...q, q: search.trim() || undefined }));
    }, 350);
    return () => clearTimeout(t);
  }, [search]);

  const filter = (patch: WorkforceHireQuery) => {
    setPage(0);
    setQuery(q => ({ ...q, ...patch }));
  };

  const run = async (id: string, work: () => Promise<unknown>, ok: string) => {
    setBusyId(id);
    try {
      await work();
      toast.success(ok);
      load();
      return true;
    } catch (err) {
      toast.error('Could not update hire', errorText(err));
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const [newKey, setNewKey] = useState<{ hire: WorkforceHireRow; apiKey: string } | null>(null);
  const replaceKey = (h: WorkforceHireRow) =>
    window.confirm(
      `Make a new API key for ${h.agentName} of ${h.customerName ?? 'this customer'}? The key they use now stops working at once.`,
    ) &&
    run(
      h.id,
      async () => setNewKey({ hire: h, apiKey: (await workforceApi.newHireKey(h.id)).apiKey }),
      'New key issued',
    );

  const openEdit = (h: WorkforceHireRow) => {
    setEditing(h);
    setEditPrice(h.price);
    setEditEnd(dateInput(h.endsAt));
    setEditCaps(h.adminLimits ?? {});
  };

  const saveEdit = async () => {
    if (!editing || !editEnd) return;
    // End of the chosen day, local time, so the agent works through that whole day. An unchanged day keeps its time.
    const endsAt = editEnd === dateInput(editing.endsAt) ? undefined : new Date(`${editEnd}T23:59:59`).toISOString();
    const limits = Object.keys(editCaps).length ? editCaps : null;
    if (
      await run(
        editing.id,
        () => workforceApi.editHire(editing.id, { price: editPrice, endsAt, limits }),
        'Hire updated',
      )
    ) {
      setEditing(null);
    }
  };

  const openUsage = (hire: WorkforceHireRow) => {
    setUsage({ hire, data: null });
    workforceApi
      .hireUsage(hire.id)
      .then(data => setUsage({ hire, data }))
      .catch(err => {
        setUsage(null);
        toast.error('Could not load usage', errorText(err));
      });
  };

  // Every row matching the filters, page by page, as a CSV file.
  const exportCsv = async () => {
    const rows: WorkforceHireRow[] = [];
    for (let offset = 0; ; offset += 200) {
      const chunk = await workforceApi.hires({ ...query, limit: 200, offset });
      rows.push(...chunk.items);
      if (rows.length >= chunk.total || !chunk.items.length) break;
    }
    const head = ['Customer', 'Sold by', 'Agent', 'Days', 'Price', 'Wholesale', 'Source', 'Starts', 'Ends', 'Status'];
    const lines = rows.map(h =>
      [
        h.customerName ?? h.customerBusinessId,
        h.partnerId ? (partners.find(p => p.id === h.partnerId)?.name ?? 'Partner') : 'You',
        h.agentName,
        h.days,
        h.price,
        h.wholesaleCharged,
        h.source,
        h.startsAt,
        h.endsAt,
        h.status,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
    const url = URL.createObjectURL(new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: 'ai-agent-hires.csv' });
    a.click();
    URL.revokeObjectURL(url);
  };

  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE)) : 1;

  return (
    <div className="aw-hired">
      <div className="aw-filters">
        <input
          className="input"
          placeholder="Search customer name"
          aria-label="Search customer name"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <select
          aria-label="Status"
          value={query.status ?? ''}
          onChange={e => filter({ status: (e.target.value || undefined) as WorkforceHireQuery['status'] })}
        >
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="expired">Expired</option>
          <option value="stopped">Stopped</option>
        </select>
        <select
          aria-label="Agent"
          value={query.agentId ?? ''}
          onChange={e => filter({ agentId: e.target.value || undefined })}
        >
          <option value="">All agents</option>
          {agents.map(a => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        {!partnerId && (
          <select
            aria-label="Sold by"
            value={query.partnerId ?? ''}
            onChange={e => filter({ partnerId: e.target.value || undefined })}
          >
            <option value="">Everyone</option>
            <option value="direct">You (direct)</option>
            {partners.map(p => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <button className="btn btn-secondary" onClick={() => exportCsv().catch(err => toast.error('Could not export hires', errorText(err)))} disabled={!data?.total}>
          <Download size={14} /> CSV
        </button>
      </div>

      {failed ? (
        <LoadError message={`Could not load hires: ${failed}`} onRetry={load} />
      ) : !data ? (
        <p className="aw-muted">Loading…</p>
      ) : data.items.length === 0 ? (
        <p className="aw-muted">No hires match.</p>
      ) : (
        <div className="aw-table-wrap">
          <table className="aw-table">
            <thead>
              <tr>
                <th>Customer</th>
                {!partnerId && <th>Sold by</th>}
                <th>Agent</th>
                <th>Plan</th>
                <th>Price</th>
                <th>Valid until</th>
                <th>Status</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {data.items.map(h => {
                const agent = agents.find(a => a.id === h.agentId);
                const partner = partners.find(p => p.id === h.partnerId);
                return (
                  <tr key={h.id}>
                    <td>
                      {h.customerName ?? h.customerBusinessId}
                      <div className="aw-muted">{SOURCE_LABEL[h.source] ?? h.source}</div>
                    </td>
                    {!partnerId && <td>{h.partnerId ? (partner?.name ?? 'Partner') : 'You'}</td>}
                    <td>
                      {agent ? `${agent.emoji} ${agent.name} · ${agent.role}` : h.agentName}
                      <div className="aw-muted">Key {h.keyPrefix}…</div>
                    </td>
                    <td>{planLabel(h.days, plans)}</td>
                    <td>
                      {h.partnerId ? (
                        <>
                          {inr(h.wholesaleCharged)} <span className="aw-muted">wholesale</span>
                        </>
                      ) : (
                        inr(h.price)
                      )}
                    </td>
                    <td>{new Date(h.endsAt).toLocaleDateString('en-IN')}</td>
                    <td>
                      <span className={`aw-status aw-status-${h.status === 'active' ? 'ok' : 'off'}`}>
                        {STATUS_LABEL[h.status]}
                      </span>
                    </td>
                    <td className="aw-actions">
                      <button className="btn btn-secondary" onClick={() => openUsage(h)}>
                        Usage
                      </button>
                      {h.status !== 'stopped' && (
                        <>
                          <button
                            className="btn btn-secondary"
                            disabled={busyId === h.id}
                            onClick={() =>
                              run(h.id, () => workforceApi.renewHire(h.id), `Renewed for ${h.days} more days`)
                            }
                          >
                            Renew {h.days} days
                          </button>
                          <button className="btn btn-secondary" disabled={busyId === h.id} onClick={() => openEdit(h)}>
                            Edit
                          </button>
                          {h.status === 'active' && (
                            <button
                              className="btn btn-secondary"
                              disabled={busyId === h.id}
                              onClick={() => replaceKey(h)}
                            >
                              New key
                            </button>
                          )}
                          <button
                            className="btn btn-secondary"
                            disabled={busyId === h.id}
                            onClick={() =>
                              window.confirm(
                                `Stop ${agent?.name ?? h.agentName} for ${h.customerName ?? 'this customer'}? Their API key stops working for good.`,
                              ) && run(h.id, () => workforceApi.stopHire(h.id), 'Agent stopped')
                            }
                          >
                            Stop
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {data && data.total > PAGE && (
        <div className="aw-pager">
          <button className="btn btn-secondary" disabled={page === 0} onClick={() => setPage(p => p - 1)}>
            Previous
          </button>
          <span className="aw-muted">
            Page {page + 1} of {pages} · {data.total} hires
          </span>
          <button className="btn btn-secondary" disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)}>
            Next
          </button>
        </div>
      )}

      {newKey && (
        <KeyDialog
          title={`New key — ${newKey.hire.agentName} for ${newKey.hire.customerName ?? 'customer'}`}
          giveTo="the customer"
          apiKey={newKey.apiKey}
          onClose={() => setNewKey(null)}
        >
          <p className="aw-muted">The old key no longer works. The hire and its end date stay the same.</p>
        </KeyDialog>
      )}

      {editing && (
        <Modal
          onClose={() => setEditing(null)}
          title={`Edit hire — ${editing.customerName ?? 'customer'}`}
          footer={
            <>
              <button className="btn btn-secondary" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={saveEdit} disabled={!editEnd || busyId === editing.id}>
                Save
              </button>
            </>
          }
        >
          <div className="aw-form">
            <label>
              Price the customer pays (₹, before GST)
              <input
                className="input"
                type="number"
                min={0}
                value={editPrice}
                onChange={e => setEditPrice(Math.max(0, Number(e.target.value) || 0))}
              />
            </label>
            <label>
              Valid until
              <input
                className="input"
                type="date"
                min={dateInput(new Date().toISOString())}
                value={editEnd}
                onChange={e => setEditEnd(e.target.value)}
              />
              <small className="aw-muted">The customer's API key stops working after this day.</small>
            </label>
            <div>
              Usage caps for this hire only
              <CapInputs
                agentId={editing.agentId}
                agentName={editing.agentName}
                value={editCaps}
                fallback={{
                  ...agents.find(a => a.id === editing.agentId)?.limits,
                  ...partners.find(p => p.id === editing.partnerId)?.agentLimits?.[editing.agentId],
                }}
                onChange={setEditCaps}
              />
              <small className="aw-muted">Empty = the partner's or the price list's cap (shown greyed).</small>
            </div>
          </div>
        </Modal>
      )}

      {usage && (
        <Modal
          onClose={() => setUsage(null)}
          title={`Usage — ${usage.hire.agentName} for ${usage.hire.customerName ?? 'customer'}`}
        >
          {!usage.data ? (
            <p className="aw-muted">Loading…</p>
          ) : Object.keys(usage.data.used).length === 0 &&
            Object.keys(usage.data.limits).length === 0 &&
            Object.keys(usage.data.caps).length === 0 ? (
            <p className="aw-muted">This agent has no counted usage or plan limits.</p>
          ) : (
            <>
              <table className="aw-table">
                <thead>
                  <tr>
                    <th>Measure</th>
                    <th>Used</th>
                    <th>Limit in force</th>
                    <th>Partner's own limit</th>
                  </tr>
                </thead>
                <tbody>
                  {[...new Set([...Object.keys(usage.data.used), ...Object.keys(usage.data.limits)])].map(k => {
                    const used = usage.data!.used[k];
                    const limit = usage.data!.limits[k];
                    const cap = usage.data!.caps[k as keyof Caps];
                    const over = (n: number | undefined) => n !== undefined && used !== undefined && used >= n;
                    return (
                      <tr key={k}>
                        <td>{LIMIT_LABEL[k] ?? k}</td>
                        <td className={over(cap) || over(limit) ? 'aw-bad' : ''}>{used ?? '—'}</td>
                        <td>{cap ?? 'none'}</td>
                        <td>{limit ?? '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="aw-muted">
                Leads are new businesses found; a pincode lookup, or a paid map search with nothing new, counts as one.
                The limit in force is the lower of your cap and the partner's own limit. When it is used up, the AI
                leaves the chats to the team, posts and calls wait, and lead searches stop until it resets. A 30-day cap is
                shared out by days: a 3-day hire gets a tenth of it, unless you set a cap for this hire. This cycle:{' '}
                {new Date(usage.data.period.cycleStart).toLocaleDateString('en-IN')} –{' '}
                {new Date(usage.data.period.cycleEnd).toLocaleDateString('en-IN')}.
              </p>
            </>
          )}
        </Modal>
      )}
    </div>
  );
}
