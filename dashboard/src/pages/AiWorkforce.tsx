import { useCallback, useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { LoadError } from '../components/LoadError';
import { useToast } from '../components/Toast';
import { HireModal } from '../components/ai-workforce/HireModal';
import { HiredTab } from '../components/ai-workforce/HiredTab';
import { Brochure } from '../components/ai-workforce/Brochure';
import { PriceListTab } from '../components/ai-workforce/PriceListTab';
import { useCatalog } from '../components/ai-workforce/useCatalog';
import { inr, type WorkforceAgent } from '../components/ai-workforce/agents';
import { monthlyCost } from '../components/ai-workforce/costs';
import { PartnersTab } from '../components/ai-workforce/PartnersTab';
import { BillingSwitch } from '../components/ai-workforce/BillingSwitch';
import {
  businessApi,
  workforceApi,
  type Business,
  type WorkforcePartnerRow,
} from '../services/api';
import '../components/ai-workforce/workforce.css';

type Tab = 'agents' | 'hired' | 'partners' | 'prices' | 'brochure';
const TABS: { id: Tab; label: string }[] = [
  { id: 'agents', label: 'Agents' },
  { id: 'hired', label: 'Hired' },
  { id: 'partners', label: 'Partners' },
  { id: 'prices', label: 'Price list' },
  { id: 'brochure', label: 'Brochure' },
];

export function AiWorkforce() {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('agents');
  const [businesses, setBusinesses] = useState<Business[]>([]);
  // Bumped after a hire so the Hired tab reloads.
  const [hiresVersion, setHiresVersion] = useState(0);
  const [partners, setPartners] = useState<WorkforcePartnerRow[]>([]);
  const [hiring, setHiring] = useState<WorkforceAgent | null>(null);
  const { catalog, agents, loaded, failed, reload, setCatalog } = useCatalog();

  const load = useCallback(() => {
    Promise.all([businessApi.list(), workforceApi.partners()])
      .then(([b, p]) => {
        // Partner and partner-customer workspaces are managed through the partner API, not hired directly.
        const managed = new Set(p.map(x => x.businessId));
        setBusinesses(b.filter(x => !managed.has(x.id) && x.plan !== 'partner-customer'));
        setPartners(p);
      })
      .catch(err => toast.error('Could not load customers', err instanceof Error ? err.message : String(err)));
  }, [toast]);

  useEffect(load, [load]);

  return (
    <div className="ai-workforce">
      <PageHeader
        title="AI Workforce"
        subtitle="Sell named AI agents directly or through partners: each hire is an API key for one agent, valid for its plan"
        action={
          tab === 'brochure' ? { label: 'Print / Save PDF', icon: <Printer size={16} />, onClick: () => window.print() } : undefined
        }
      />

      <BillingSwitch />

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

      {failed && (
        <LoadError message="Could not load your price list. The prices here are the suggested ones." onRetry={reload} />
      )}

      {tab === 'agents' && (
        <div className="aw-grid">
          {agents.map(a => (
            <section key={a.id} className="card aw-card" style={{ borderTopColor: a.color }}>
              <h3>
                <span aria-hidden="true">{a.emoji}</span> {a.name}
              </h3>
              <p className="aw-role">{a.role}</p>
              <p>{a.tagline}</p>
              <ul>
                {a.highlights.map(h => (
                  <li key={h}>{h}</li>
                ))}
              </ul>
              <p className="aw-price">
                {inr(a.monthlyPrice)}/month
                <span className="aw-muted">
                  {' '}
                  · est. cost {inr(monthlyCost(a.id))} · profit {inr(a.monthlyPrice - monthlyCost(a.id))}
                </span>
              </p>
              <button className="btn btn-primary" onClick={() => setHiring(a)}>
                Hire {a.name}
              </button>
            </section>
          ))}
        </div>
      )}

      {tab === 'hired' && (
        <HiredTab partners={partners} agents={agents} plans={catalog.plans} reloadKey={hiresVersion} />
      )}
      {tab === 'partners' && (
        <PartnersTab partners={partners} agents={agents} plans={catalog.plans} onChanged={load} />
      )}
      {/* Mounted only once the saved list is in, so the editor never starts from the defaults by mistake. */}
      {tab === 'prices' && loaded && !failed && <PriceListTab catalog={catalog} onSaved={setCatalog} />}
      {tab === 'brochure' && !failed && <Brochure agents={agents} catalog={catalog} />}

      {hiring && (
        <HireModal
          agent={hiring}
          businesses={businesses}
          catalog={catalog}
          onClose={() => setHiring(null)}
          onHired={() => {
            load();
            setHiresVersion(v => v + 1);
          }}
        />
      )}
    </div>
  );
}
