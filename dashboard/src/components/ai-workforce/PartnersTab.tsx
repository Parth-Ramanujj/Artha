import { useState } from 'react';
import { Copy, Plus } from 'lucide-react';
import { Modal } from '../Modal';
import { useToast } from '../Toast';
import { walletApi, workforceApi, type WorkforcePartnerRow } from '../../services/api';
import { inr, type WorkforceAgent, type WorkforcePlan } from './agents';
import { PartnerForm, type PartnerDraft } from './PartnerForm';
import { PartnerDetail } from './PartnerDetail';

interface PartnersTabProps {
  partners: WorkforcePartnerRow[];
  agents: WorkforceAgent[];
  plans: WorkforcePlan[];
  onChanged: () => void;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const NEW_PARTNER: PartnerDraft = {
  name: '',
  contact: '',
  maxCustomers: 10,
  discountPct: 40,
  agentPrices: {},
  allowedAgents: null,
  agentLimits: {},
  isActive: true,
};
const API_BASE = `${window.location.origin}/api`;

/**
 * Resellers. Each gets a partner API key and a prepaid wallet; through the partner API they add their own
 * customers and hire agents for them at wholesale. Every setting here applies at once.
 */
export function PartnersTab({ partners, agents, plans, onChanged }: PartnersTabProps) {
  const toast = useToast();
  const [form, setForm] = useState<{ id: string | null; draft: PartnerDraft } | null>(null);
  const [saving, setSaving] = useState(false);
  const [shownKey, setShownKey] = useState<{ partner: string; key: string } | null>(null);
  const [topUp, setTopUp] = useState<{ partner: WorkforcePartnerRow; amount: number; note: string } | null>(null);
  const [detail, setDetail] = useState<WorkforcePartnerRow | null>(null);

  const act = async (work: () => Promise<unknown>, ok: string) => {
    setSaving(true);
    try {
      await work();
      toast.success(ok);
      onChanged();
      return true;
    } catch (err) {
      toast.error('Could not save', errorText(err));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    if (!form) return;
    const { draft } = form;
    const agentLimits = Object.fromEntries(Object.entries(draft.agentLimits).filter(([, c]) => Object.keys(c).length));
    const data = {
      ...draft,
      contact: draft.contact.trim() || null,
      agentPrices: Object.keys(draft.agentPrices).length ? draft.agentPrices : null,
      agentLimits: Object.keys(agentLimits).length ? agentLimits : null,
    };
    if (form.id) {
      const id = form.id;
      if (await act(() => workforceApi.updatePartner(id, data), 'Partner updated')) setForm(null);
      return;
    }
    await act(async () => {
      const { apiKey } = await workforceApi.createPartner(data);
      setShownKey({ partner: draft.name, key: apiKey.key });
      setForm(null);
    }, 'Partner created');
  };

  const edit = (p: WorkforcePartnerRow) =>
    setForm({
      id: p.id,
      draft: {
        name: p.name,
        contact: p.contact ?? '',
        maxCustomers: p.maxCustomers,
        discountPct: p.discountPct,
        agentPrices: p.agentPrices ?? {},
        allowedAgents: p.allowedAgents,
        agentLimits: p.agentLimits ?? {},
        isActive: p.isActive,
      },
    });

  return (
    <div className="aw-partners">
      <div className="aw-actions">
        <button className="btn btn-primary" onClick={() => setForm({ id: null, draft: NEW_PARTNER })}>
          <Plus size={14} /> Add partner
        </button>
      </div>

      <section className="card aw-guide">
        <h3>How partners use it</h3>
        <ol>
          <li>Add a partner here and give them their partner API key, plus the Partner API guide.</li>
          <li>They pay you; you top up their wallet. Each hire takes your wholesale price from it.</li>
          <li>
            From their own software they call <code>{API_BASE}/ai-workforce/partner/…</code> with the header{' '}
            <code>X-API-Key</code>: add a customer, hire an agent, and give the returned agent key to that customer.
          </li>
        </ol>
      </section>

      {partners.length === 0 ? (
        <p className="aw-muted">No partners yet.</p>
      ) : (
        <div className="aw-table-wrap">
          <table className="aw-table">
            <thead>
              <tr>
                <th>Partner</th>
                <th>Customers</th>
                <th>Active hires</th>
                <th>Wallet</th>
                <th>Pays</th>
                <th>Status</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {partners.map(p => (
                <tr key={p.id}>
                  <td>
                    {p.name}
                    {p.contact && <div className="aw-muted">{p.contact}</div>}
                  </td>
                  <td>
                    {p.customerCount} / {p.maxCustomers}
                  </td>
                  <td>{p.activeHires}</td>
                  <td className={p.walletBalance > 0 ? '' : 'aw-bad'}>{inr(p.walletBalance)}</td>
                  <td>
                    {p.discountPct}% below retail
                    {p.agentPrices && Object.keys(p.agentPrices).length > 0 && (
                      <div className="aw-muted">+ {Object.keys(p.agentPrices).length} fixed prices</div>
                    )}
                  </td>
                  <td>
                    <span className={`aw-status aw-status-${p.isActive ? 'ok' : 'off'}`}>
                      {p.isActive ? 'Active' : 'Paused'}
                    </span>
                  </td>
                  <td className="aw-actions">
                    <button className="btn btn-primary" onClick={() => setDetail(p)}>
                      Details
                    </button>
                    <button className="btn btn-secondary" onClick={() => setTopUp({ partner: p, amount: 5000, note: '' })}>
                      Top up
                    </button>
                    <button className="btn btn-secondary" onClick={() => edit(p)}>
                      Edit
                    </button>
                    <button
                      className="btn btn-secondary"
                      disabled={saving}
                      onClick={() =>
                        window.confirm(
                          `Make a new API key for ${p.name}? Their current key stops working at once, and so does their software until they use the new one.`,
                        ) &&
                        act(async () => {
                          const key = await workforceApi.newPartnerKey(p.id);
                          setShownKey({ partner: p.name, key: key.key });
                        }, 'New key issued')
                      }
                    >
                      New key
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {form && (
        <Modal
          onClose={() => setForm(null)}
          title={form.id ? `Edit ${form.draft.name}` : 'Add partner'}
          footer={
            <>
              <button className="btn btn-secondary" onClick={() => setForm(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={save} disabled={saving || form.draft.name.trim().length < 2}>
                {form.id ? 'Save' : 'Create and get API key'}
              </button>
            </>
          }
        >
          <PartnerForm draft={form.draft} agents={agents} onChange={draft => setForm({ ...form, draft })} />
        </Modal>
      )}

      {topUp && (
        <Modal
          onClose={() => setTopUp(null)}
          title={`Wallet — ${topUp.partner.name}`}
          footer={
            <>
              <button className="btn btn-secondary" onClick={() => setTopUp(null)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                disabled={saving || !topUp.amount}
                onClick={async () => {
                  const { partner, amount, note } = topUp;
                  const label = note.trim() || (amount > 0 ? 'Payment received' : 'Correction');
                  if (await act(() => walletApi.adminAdjust(partner.businessId, amount, label), 'Wallet updated')) {
                    setTopUp(null);
                  }
                }}
              >
                Save
              </button>
            </>
          }
        >
          <div className="aw-form">
            <p>
              Balance now: <strong>{inr(topUp.partner.walletBalance)}</strong>
            </p>
            <label>
              Amount (₹) — negative to take money back
              <input
                className="input"
                type="number"
                value={topUp.amount}
                onChange={e => setTopUp({ ...topUp, amount: Number(e.target.value) || 0 })}
              />
            </label>
            <label>
              Note (e.g. UPI reference)
              <input
                className="input"
                maxLength={200}
                value={topUp.note}
                onChange={e => setTopUp({ ...topUp, note: e.target.value })}
              />
            </label>
          </div>
        </Modal>
      )}

      {shownKey && (
        <Modal
          onClose={() => setShownKey(null)}
          title={`Partner API key — ${shownKey.partner}`}
          footer={
            <button className="btn btn-primary" onClick={() => setShownKey(null)}>
              Done
            </button>
          }
        >
          <p>Give this key to the partner. It is shown only once.</p>
          <div className="aw-key">
            <code>{shownKey.key}</code>
            <button
              className="btn btn-secondary"
              aria-label="Copy API key"
              onClick={() => navigator.clipboard.writeText(shownKey.key).then(() => toast.success('API key copied'))}
            >
              <Copy size={14} />
            </button>
          </div>
          <p className="aw-muted">
            It is for the partner API ({API_BASE}/ai-workforce/partner). It also opens the partner's own workspace,
            wallet and WhatsApp numbers, but never your settings or another customer's data. If it leaks, make a new key.
          </p>
        </Modal>
      )}
      {detail && (
        <PartnerDetail partner={detail} partners={partners} agents={agents} plans={plans} onClose={() => setDetail(null)} />
      )}
    </div>
  );
}
