import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useToast } from '../Toast';
import { workforceApi } from '../../services/api';
import { DEFAULT_CATALOG, DEFAULT_HIREABLE, inr, type Caps, type WorkforceCatalog, type WorkforcePlan } from './agents';
import { CapInputs } from './CapInputs';
import { monthlyCost } from './costs';

interface PriceListTabProps {
  catalog: WorkforceCatalog;
  onSaved: (catalog: WorkforceCatalog) => void;
}

const num = (v: string) => Math.max(0, Number(v) || 0);

/** Super admin edits agent prices, plan lengths (days) and discounts. Applies to new hires and the brochure. */
export function PriceListTab({ catalog, onSaved }: PriceListTabProps) {
  const toast = useToast();
  const [draft, setDraft] = useState<WorkforceCatalog>(catalog);
  const [saving, setSaving] = useState(false);

  const priceOf = (id: string) => draft.agents.find(a => a.id === id);
  const setAgent = (id: string, patch: { monthlyPrice?: number; includes?: string; limits?: Caps }) => {
    const base = priceOf(id) ?? { id, monthlyPrice: DEFAULT_HIREABLE.find(a => a.id === id)?.monthlyPrice ?? 0 };
    setDraft(d => ({ ...d, agents: [...d.agents.filter(a => a.id !== id), { ...base, ...patch }] }));
  };
  const setPlan = (i: number, patch: Partial<WorkforcePlan>) =>
    setDraft(d => ({ ...d, plans: d.plans.map((p, j) => (j === i ? { ...p, ...patch } : p)) }));

  const save = async () => {
    const plans = [...draft.plans].sort((a, b) => a.days - b.days);
    if (plans.some(p => !p.label.trim() || p.days < 1)) {
      toast.error('Every plan needs a name and at least 1 day');
      return;
    }
    setSaving(true);
    try {
      const saved = await workforceApi.saveCatalog({ ...draft, plans });
      setDraft(saved);
      onSaved(saved);
      toast.success('Price list saved');
    } catch (err) {
      toast.error('Could not save price list', err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="aw-pricelist">
      <section className="card">
        <h3>Agent prices (per month, ₹ before GST)</h3>
        <div className="aw-table-wrap">
          <table className="aw-table">
            <thead>
              <tr>
                <th>Agent</th>
                <th>Price / month</th>
                <th>Included usage (shown on brochure)</th>
                <th>Usage caps (enforced, empty = no cap)</th>
                <th>Est. cost / month</th>
              </tr>
            </thead>
            <tbody>
              {DEFAULT_HIREABLE.map(a => {
                const row = priceOf(a.id);
                const price = row?.monthlyPrice ?? a.monthlyPrice;
                return (
                  <tr key={a.id}>
                    <td>
                      {a.emoji} {a.name} <span className="aw-muted">{a.role}</span>
                    </td>
                    <td>
                      <input
                        className="input input-sm"
                        type="number"
                        min={0}
                        aria-label={`${a.name} price per month`}
                        value={price}
                        onChange={e => setAgent(a.id, { monthlyPrice: num(e.target.value) })}
                      />
                    </td>
                    <td>
                      <input
                        className="input input-sm aw-wide"
                        maxLength={120}
                        aria-label={`${a.name} included usage`}
                        value={row ? (row.includes ?? '') : (a.includes ?? '')}
                        onChange={e => setAgent(a.id, { includes: e.target.value })}
                      />
                    </td>
                    <td>
                      <CapInputs
                        agentId={a.id}
                        agentName={a.name}
                        value={row?.limits}
                        onChange={limits => setAgent(a.id, { limits })}
                      />
                    </td>
                    <td className={price > monthlyCost(a.id) ? '' : 'aw-bad'}>{inr(monthlyCost(a.id))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <small className="aw-muted">
          Caps apply to every hire of the agent, also partners' customers. When a cap is used up, the AI leaves
          the chats to the team, posts and calls wait, and lead searches stop until it resets or you raise it. A partner or a single hire can get its own caps.
        </small>
        <label className="aw-inline">
          One-time setup fee ₹
          <input
            className="input input-sm"
            type="number"
            min={0}
            value={draft.setupFee}
            onChange={e => setDraft(d => ({ ...d, setupFee: num(e.target.value) }))}
          />
        </label>
      </section>

      <section className="card">
        <h3>Plans</h3>
        <p className="aw-muted">
          A plan's price = monthly price × days ÷ 30, minus its discount. A custom length gets the discount of the
          longest plan it reaches.
        </p>
        <div className="aw-table-wrap">
          <table className="aw-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Days</th>
                <th>Discount %</th>
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {draft.plans.map((p, i) => (
                <tr key={i}>
                  <td>
                    <input
                      className="input input-sm"
                      maxLength={30}
                      aria-label="Plan name"
                      value={p.label}
                      onChange={e => setPlan(i, { label: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      className="input input-sm"
                      type="number"
                      min={1}
                      max={3650}
                      aria-label={`${p.label} days`}
                      value={p.days}
                      onChange={e => setPlan(i, { days: Math.min(3650, Math.round(num(e.target.value))) })}
                    />
                  </td>
                  <td>
                    <input
                      className="input input-sm"
                      type="number"
                      min={0}
                      max={90}
                      aria-label={`${p.label} discount percent`}
                      value={p.discountPct}
                      onChange={e => setPlan(i, { discountPct: Math.min(90, num(e.target.value)) })}
                    />
                  </td>
                  <td>
                    <button
                      className="btn btn-icon"
                      aria-label={`Remove ${p.label}`}
                      disabled={draft.plans.length <= 1}
                      onClick={() => setDraft(d => ({ ...d, plans: d.plans.filter((_, j) => j !== i) }))}
                    >
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button
          className="btn btn-secondary"
          disabled={draft.plans.length >= 12}
          onClick={() => setDraft(d => ({ ...d, plans: [...d.plans, { label: 'New plan', days: 15, discountPct: 0 }] }))}
        >
          <Plus size={14} /> Add plan
        </button>
      </section>

      <div className="aw-actions">
        <button className="btn btn-primary" onClick={save} disabled={saving}>
          Save price list
        </button>
        <button className="btn btn-secondary" onClick={() => setDraft(DEFAULT_CATALOG)} disabled={saving}>
          Reset to suggested prices
        </button>
      </div>
    </div>
  );
}
