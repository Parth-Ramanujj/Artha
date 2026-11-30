import { useState } from 'react';
import { Copy, Loader2 } from 'lucide-react';
import { Modal } from '../Modal';
import { useToast } from '../Toast';
import { apiKeyApi, businessApi, type Business } from '../../services/api';
import {
  GST_RATE,
  addDays,
  costFor,
  inr,
  planLabel,
  suggestedPrice,
  type AgentHire,
  type WorkforceAgent,
  type WorkforceCatalog,
} from './agents';

interface HireModalProps {
  agent: WorkforceAgent;
  businesses: Business[];
  catalog: WorkforceCatalog;
  onClose: () => void;
  onHired: () => void;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Hire = an API key approved only for this agent's features, scoped to one customer workspace, expiring at plan end. */
export function HireModal({ agent, businesses, catalog, onClose, onHired }: HireModalProps) {
  const toast = useToast();
  const [businessId, setBusinessId] = useState(businesses[0]?.id ?? '');
  const { plans } = catalog;
  const [days, setDays] = useState(plans[0]?.days ?? 30);
  const [price, setPrice] = useState(suggestedPrice(agent.monthlyPrice, plans[0]?.days ?? 30, plans));
  const [withSetup, setWithSetup] = useState(true);
  const [saving, setSaving] = useState(false);
  const [rawKey, setRawKey] = useState<string | null>(null);

  const pickDays = (d: number) => {
    const clean = Math.max(1, Math.min(3650, Math.round(d) || 1));
    setDays(clean);
    setPrice(suggestedPrice(agent.monthlyPrice, clean, plans));
  };

  const setupFee = withSetup ? catalog.setupFee : 0;
  const cost = costFor(agent.estMonthlyCost, days);
  const profit = price - cost;
  const endsAt = addDays(new Date(), days);
  const business = businesses.find(b => b.id === businessId);

  const hire = async () => {
    if (!business) return;
    setSaving(true);
    try {
      const key = await apiKeyApi.create({
        name: `${agent.name} (${agent.role}) - ${business.name}`.slice(0, 100),
        role: 'operator',
        businessId: business.id,
        allowedFeatures: agent.features,
        expiresAt: endsAt.toISOString(),
      });
      const record: AgentHire = {
        id: key.id,
        agentId: agent.id,
        keyPrefix: key.keyPrefix,
        days,
        price,
        setupFee,
        startsAt: new Date().toISOString(),
        endsAt: endsAt.toISOString(),
      };
      // PUT replaces settings wholesale, so keep every other workspace setting.
      const settings = business.settings ?? {};
      const hires = Array.isArray(settings.agentHires) ? (settings.agentHires as AgentHire[]) : [];
      await businessApi.update(business.id, { settings: { ...settings, agentHires: [...hires, record] } });
      setRawKey(key.apiKey ?? null);
      onHired();
    } catch (err) {
      toast.error('Could not hire agent', errorText(err));
    } finally {
      setSaving(false);
    }
  };

  if (rawKey) {
    return (
      <Modal
        onClose={onClose}
        title={`${agent.name} hired for ${business?.name}`}
        footer={
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        }
      >
        <p>Give this API key to the customer. It is shown only once.</p>
        <div className="aw-key">
          <code>{rawKey}</code>
          <button
            className="btn btn-secondary"
            aria-label="Copy API key"
            onClick={() => navigator.clipboard.writeText(rawKey).then(() => toast.success('API key copied'))}
          >
            <Copy size={14} />
          </button>
        </div>
        <p className="aw-muted">
          It works only for {agent.name}'s features and stops on {endsAt.toLocaleDateString('en-IN')}. The customer can
          also log in to the dashboard with it.
        </p>
      </Modal>
    );
  }

  return (
    <Modal
      onClose={onClose}
      title={`Hire ${agent.name} — ${agent.role}`}
      footer={
        <>
          <button className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={hire} disabled={!business || saving || price < 0}>
            {saving && <Loader2 size={14} className="animate-spin" />} Hire and create API key
          </button>
        </>
      }
    >
      {businesses.length === 0 ? (
        <p>Create a workspace for the customer first (Administration → Workspaces).</p>
      ) : (
        <div className="aw-form">
          <label>
            Customer workspace
            <select value={businessId} onChange={e => setBusinessId(e.target.value)}>
              {businesses.map(b => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>

          <fieldset className="aw-periods">
            <legend>Plan</legend>
            {plans.map(p => (
              <button
                key={`${p.label}-${p.days}`}
                type="button"
                className={`btn ${days === p.days ? 'btn-primary' : 'btn-secondary'}`}
                aria-pressed={days === p.days}
                onClick={() => pickDays(p.days)}
              >
                {p.label}
              </button>
            ))}
            <label className="aw-inline">
              Days
              <input
                className="input input-sm"
                type="number"
                min={1}
                max={3650}
                value={days}
                onChange={e => pickDays(Number(e.target.value))}
              />
            </label>
          </fieldset>

          <label>
            Price for {planLabel(days, plans).toLowerCase()} (₹, before GST)
            <input
              className="input"
              type="number"
              min={0}
              value={price}
              onChange={e => setPrice(Math.max(0, Number(e.target.value) || 0))}
            />
            <small className="aw-muted">
              Suggested {inr(suggestedPrice(agent.monthlyPrice, days, plans))} ({inr(agent.monthlyPrice)}/month with the
              plan discount). Change it freely.
            </small>
          </label>

          <label className="aw-inline">
            <input type="checkbox" checked={withSetup} onChange={e => setWithSetup(e.target.checked)} />
            One-time setup fee {inr(catalog.setupFee)}
          </label>

          <dl className="aw-summary">
            <dt>Customer pays</dt>
            <dd>
              {inr((price + setupFee) * (1 + GST_RATE))} <span className="aw-muted">incl. 18% GST</span>
            </dd>
            <dt>Your estimated cost</dt>
            <dd>{inr(cost)}</dd>
            <dt>Your estimated profit</dt>
            <dd className={profit > 0 ? 'aw-good' : 'aw-bad'}>
              {inr(profit + setupFee)} {price > 0 && `(${Math.round((profit / price) * 100)}% margin)`}
            </dd>
            <dt>Valid until</dt>
            <dd>{endsAt.toLocaleDateString('en-IN')}</dd>
          </dl>
        </div>
      )}
    </Modal>
  );
}
