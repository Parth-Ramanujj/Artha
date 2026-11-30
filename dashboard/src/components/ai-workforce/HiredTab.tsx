import { useState } from 'react';
import { Modal } from '../Modal';
import { useToast } from '../Toast';
import { apiKeyApi, businessApi, type ApiKey, type Business } from '../../services/api';
import { addDays, inr, planLabel, type AgentHire, type WorkforceAgent, type WorkforcePlan } from './agents';

interface HiredTabProps {
  businesses: Business[];
  keys: ApiKey[];
  agents: WorkforceAgent[];
  plans: WorkforcePlan[];
  onChanged: () => void;
}

type Row = { business: Business; hire: AgentHire };

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const hiresOf = (b: Business) =>
  Array.isArray(b.settings?.agentHires) ? (b.settings.agentHires as AgentHire[]) : [];
// Hires from the first version stored months instead of days.
const daysOf = (h: AgentHire) => h.days || ((h as { months?: number }).months ?? 1) * 30;
const dateInput = (iso: string) => iso.slice(0, 10);

export function HiredTab({ businesses, keys, agents, plans, onChanged }: HiredTabProps) {
  const toast = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Row | null>(null);
  const [editPrice, setEditPrice] = useState(0);
  const [editEnd, setEditEnd] = useState('');

  const rows: Row[] = businesses.flatMap(b => hiresOf(b).map(h => ({ business: b, hire: h })));
  if (rows.length === 0) return <p className="aw-muted">No agent hired yet. Pick an agent and click Hire.</p>;

  const saveHire = (b: Business, next: AgentHire) =>
    businessApi.update(b.id, {
      settings: { ...b.settings, agentHires: hiresOf(b).map(h => (h.id === next.id ? next : h)) },
    });

  const run = async (id: string, work: () => Promise<unknown>, ok: string) => {
    setBusyId(id);
    try {
      await work();
      toast.success(ok);
      onChanged();
      return true;
    } catch (err) {
      toast.error('Could not update hire', errorText(err));
      return false;
    } finally {
      setBusyId(null);
    }
  };

  // The key's expiry is what actually stops the agent, so it always changes together with the record.
  const setEnd = (b: Business, h: AgentHire, endsAt: string, price: number, ok: string) =>
    run(
      h.id,
      async () => {
        await apiKeyApi.update(h.id, { expiresAt: endsAt });
        await saveHire(b, { ...h, endsAt, price });
      },
      ok,
    );

  // Renewing starts from today if the plan already ran out, otherwise extends the current end date.
  const renew = (b: Business, h: AgentHire) => {
    const base = new Date(Math.max(Date.now(), new Date(h.endsAt).getTime()));
    const endsAt = addDays(base, daysOf(h)).toISOString();
    return setEnd(b, h, endsAt, h.price, `Renewed until ${new Date(endsAt).toLocaleDateString('en-IN')}`);
  };

  const openEdit = (row: Row) => {
    setEditing(row);
    setEditPrice(row.hire.price);
    setEditEnd(dateInput(row.hire.endsAt));
  };

  const saveEdit = async () => {
    if (!editing || !editEnd) return;
    // End of the chosen day, local time, so the agent works through that whole day.
    const endsAt = new Date(`${editEnd}T23:59:59`).toISOString();
    if (await setEnd(editing.business, editing.hire, endsAt, editPrice, 'Hire updated')) setEditing(null);
  };

  return (
    <div className="aw-table-wrap">
      <table className="aw-table">
        <thead>
          <tr>
            <th>Customer</th>
            <th>Agent</th>
            <th>Plan</th>
            <th>Price</th>
            <th>Valid until</th>
            <th>Status</th>
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {rows.map(row => {
            const { business: b, hire: h } = row;
            const agent = agents.find(a => a.id === h.agentId);
            const key = keys.find(k => k.id === h.id);
            const expired = new Date(h.endsAt).getTime() < Date.now();
            const status = !key ? 'Key deleted' : !key.isActive ? 'Stopped' : expired ? 'Expired' : 'Active';
            return (
              <tr key={h.id}>
                <td>{b.name}</td>
                <td>
                  {agent ? `${agent.emoji} ${agent.name} · ${agent.role}` : h.agentId}
                  <div className="aw-muted">Key {h.keyPrefix}…</div>
                </td>
                <td>{planLabel(daysOf(h), plans)}</td>
                <td>{inr(h.price)}</td>
                <td>{new Date(h.endsAt).toLocaleDateString('en-IN')}</td>
                <td>
                  <span className={`aw-status aw-status-${status === 'Active' ? 'ok' : 'off'}`}>{status}</span>
                </td>
                <td className="aw-actions">
                  {key?.isActive && (
                    <>
                      <button className="btn btn-secondary" disabled={busyId === h.id} onClick={() => renew(b, h)}>
                        Renew {daysOf(h)} days
                      </button>
                      <button className="btn btn-secondary" disabled={busyId === h.id} onClick={() => openEdit(row)}>
                        Edit
                      </button>
                      <button
                        className="btn btn-secondary"
                        disabled={busyId === h.id}
                        onClick={() =>
                          window.confirm(
                            `Stop ${agent?.name ?? 'this agent'} for ${b.name}? Their API key stops working.`,
                          ) && run(h.id, () => apiKeyApi.revoke(h.id), 'Agent stopped')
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

      {editing && (
        <Modal
          onClose={() => setEditing(null)}
          title={`Edit hire — ${editing.business.name}`}
          footer={
            <>
              <button className="btn btn-secondary" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={saveEdit} disabled={!editEnd || busyId === editing.hire.id}>
                Save
              </button>
            </>
          }
        >
          <div className="aw-form">
            <label>
              Price (₹, before GST)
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
          </div>
        </Modal>
      )}
    </div>
  );
}
