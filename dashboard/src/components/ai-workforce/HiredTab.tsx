import { useState } from 'react';
import { Modal } from '../Modal';
import { useToast } from '../Toast';
import { workforceApi, type WorkforceHireRow, type WorkforcePartnerRow } from '../../services/api';
import { inr, planLabel, type WorkforceAgent, type WorkforcePlan } from './agents';

interface HiredTabProps {
  hires: WorkforceHireRow[];
  partners: WorkforcePartnerRow[];
  agents: WorkforceAgent[];
  plans: WorkforcePlan[];
  onChanged: () => void;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const dateInput = (iso: string) => iso.slice(0, 10);
const STATUS_LABEL = { active: 'Active', expired: 'Expired', stopped: 'Stopped' } as const;

/** Every hire: yours and your partners'. Renew, edit or stop; the agent's API key follows each change. */
export function HiredTab({ hires, partners, agents, plans, onChanged }: HiredTabProps) {
  const toast = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<WorkforceHireRow | null>(null);
  const [editPrice, setEditPrice] = useState(0);
  const [editEnd, setEditEnd] = useState('');

  if (hires.length === 0) return <p className="aw-muted">No agent hired yet. Pick an agent and click Hire.</p>;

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

  const openEdit = (h: WorkforceHireRow) => {
    setEditing(h);
    setEditPrice(h.price);
    setEditEnd(dateInput(h.endsAt));
  };

  const saveEdit = async () => {
    if (!editing || !editEnd) return;
    // End of the chosen day, local time, so the agent works through that whole day.
    const endsAt = new Date(`${editEnd}T23:59:59`).toISOString();
    if (await run(editing.id, () => workforceApi.editHire(editing.id, { price: editPrice, endsAt }), 'Hire updated')) {
      setEditing(null);
    }
  };

  return (
    <div className="aw-table-wrap">
      <table className="aw-table">
        <thead>
          <tr>
            <th>Customer</th>
            <th>Sold by</th>
            <th>Agent</th>
            <th>Plan</th>
            <th>Price</th>
            <th>Valid until</th>
            <th>Status</th>
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {hires.map(h => {
            const agent = agents.find(a => a.id === h.agentId);
            const partner = partners.find(p => p.id === h.partnerId);
            return (
              <tr key={h.id}>
                <td>{h.customerName ?? h.customerBusinessId}</td>
                <td>{h.partnerId ? (partner?.name ?? 'Partner') : 'You'}</td>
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
          </div>
        </Modal>
      )}
    </div>
  );
}
