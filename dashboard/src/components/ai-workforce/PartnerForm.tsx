import { inr, metricsOf, type Caps, type WorkforceAgent } from './agents';
import { monthlyCost } from './costs';
import { CapInputs } from './CapInputs';

export interface PartnerDraft {
  name: string;
  contact: string;
  maxCustomers: number;
  discountPct: number;
  /** Fixed monthly wholesale price per agent id; agents not listed use the discount. */
  agentPrices: Record<string, number>;
  /** null = may sell every agent. */
  allowedAgents: string[] | null;
  /** Usage caps per agent id for this partner's customers; missing = the price list's caps. */
  agentLimits: Record<string, Caps>;
  isActive: boolean;
}

interface PartnerFormProps {
  draft: PartnerDraft;
  agents: WorkforceAgent[];
  onChange: (draft: PartnerDraft) => void;
}

const num = (v: string) => Math.max(0, Number(v) || 0);

/** Every live setting of a partner, with the wholesale price each agent ends up at. */
export function PartnerForm({ draft, agents, onChange }: PartnerFormProps) {
  const set = (patch: Partial<PartnerDraft>) => onChange({ ...draft, ...patch });
  const allowed = (id: string) => !draft.allowedAgents || draft.allowedAgents.includes(id);

  const toggleAgent = (id: string) => {
    const current = draft.allowedAgents ?? agents.map(a => a.id);
    const next = current.includes(id) ? current.filter(a => a !== id) : [...current, id];
    set({ allowedAgents: next.length === agents.length ? null : next });
  };

  const setFixedPrice = (id: string, value: string) => {
    const rest = Object.fromEntries(Object.entries(draft.agentPrices).filter(([k]) => k !== id));
    set({ agentPrices: value === '' ? rest : { ...rest, [id]: num(value) } });
  };

  return (
    <div className="aw-form">
      <label>
        Partner name
        <input className="input" maxLength={100} value={draft.name} onChange={e => set({ name: e.target.value })} />
      </label>
      <label>
        Contact (phone or email)
        <input className="input" maxLength={150} value={draft.contact} onChange={e => set({ contact: e.target.value })} />
      </label>
      <div className="aw-row">
        <label>
          Max customers
          <input
            className="input"
            type="number"
            min={0}
            value={draft.maxCustomers}
            onChange={e => set({ maxCustomers: Math.round(num(e.target.value)) })}
          />
        </label>
        <label>
          Discount below retail (%)
          <input
            className="input"
            type="number"
            min={0}
            max={95}
            value={draft.discountPct}
            onChange={e => set({ discountPct: Math.min(95, Math.round(num(e.target.value))) })}
          />
        </label>
      </div>

      <fieldset className="aw-fieldset">
        <legend>Agents they can sell, and what they pay you per month</legend>
        <table className="aw-table">
          <thead>
            <tr>
              <th>Agent</th>
              <th>Retail</th>
              <th>Fixed price (optional)</th>
              <th>They pay</th>
            </tr>
          </thead>
          <tbody>
            {agents.map(a => {
              const fixed = draft.agentPrices[a.id];
              const pays = fixed ?? Math.round(a.monthlyPrice * (1 - draft.discountPct / 100));
              return (
                <tr key={a.id}>
                  <td>
                    <label className="aw-inline">
                      <input type="checkbox" checked={allowed(a.id)} onChange={() => toggleAgent(a.id)} />
                      {a.emoji} {a.name}
                    </label>
                  </td>
                  <td>{inr(a.monthlyPrice)}</td>
                  <td>
                    <input
                      className="input input-sm"
                      type="number"
                      min={0}
                      placeholder="use discount"
                      aria-label={`${a.name} fixed monthly price`}
                      value={fixed ?? ''}
                      onChange={e => setFixedPrice(a.id, e.target.value)}
                    />
                  </td>
                  <td className={pays < monthlyCost(a.id) ? 'aw-bad' : ''}>
                    {allowed(a.id) ? inr(pays) : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <small className="aw-muted">Red = below your estimated running cost. Longer plans get the plan discount on top.</small>
      </fieldset>

      <fieldset className="aw-fieldset">
        <legend>Usage caps for their customers</legend>
        <table className="aw-table">
          <tbody>
            {agents
              .filter(a => allowed(a.id) && metricsOf(a.id).length)
              .map(a => (
                <tr key={a.id}>
                  <td>
                    {a.emoji} {a.name}
                  </td>
                  <td>
                    <CapInputs
                      agentId={a.id}
                      agentName={a.name}
                      value={draft.agentLimits[a.id]}
                      fallback={a.limits}
                      onChange={caps => set({ agentLimits: { ...draft.agentLimits, [a.id]: caps } })}
                    />
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
        <small className="aw-muted">
          Empty = the price list's cap (shown greyed). When a cap is used up, the AI leaves the chats to
          the team, posts and calls wait, and lead searches stop.
        </small>
      </fieldset>

      <label className="aw-inline">
        <input type="checkbox" checked={draft.isActive} onChange={e => set({ isActive: e.target.checked })} />
        Active — untick to pause: no new customers, hires or renewals (running agents keep working)
      </label>
    </div>
  );
}
