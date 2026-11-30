import { useCallback, useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { useToast } from '../components/Toast';
import { HireModal } from '../components/ai-workforce/HireModal';
import { HiredTab } from '../components/ai-workforce/HiredTab';
import { Brochure } from '../components/ai-workforce/Brochure';
import { PriceListTab } from '../components/ai-workforce/PriceListTab';
import { useCatalog } from '../components/ai-workforce/useCatalog';
import { inr, type WorkforceAgent } from '../components/ai-workforce/agents';
import { apiKeyApi, businessApi, type ApiKey, type Business } from '../services/api';
import '../components/ai-workforce/workforce.css';

type Tab = 'agents' | 'hired' | 'prices' | 'brochure';
const TABS: { id: Tab; label: string }[] = [
  { id: 'agents', label: 'Agents' },
  { id: 'hired', label: 'Hired' },
  { id: 'prices', label: 'Price list' },
  { id: 'brochure', label: 'Brochure' },
];

export function AiWorkforce() {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('agents');
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [hiring, setHiring] = useState<WorkforceAgent | null>(null);
  const { catalog, agents, loaded, setCatalog } = useCatalog();

  const load = useCallback(() => {
    Promise.all([businessApi.list(), apiKeyApi.list()])
      .then(([b, k]) => {
        setBusinesses(b);
        setKeys(k);
      })
      .catch(err => toast.error('Could not load customers', err instanceof Error ? err.message : String(err)));
  }, [toast]);

  useEffect(load, [load]);

  return (
    <div className="ai-workforce">
      <PageHeader
        title="AI Workforce"
        subtitle="Sell named AI agents to your customers: hire one for a workspace, set the plan and price, and hand over its API key"
        action={
          tab === 'brochure' ? { label: 'Print / Save PDF', icon: <Printer size={16} />, onClick: () => window.print() } : undefined
        }
      />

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
                  · est. cost {inr(a.estMonthlyCost)} · profit {inr(a.monthlyPrice - a.estMonthlyCost)}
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
        <HiredTab businesses={businesses} keys={keys} agents={agents} plans={catalog.plans} onChanged={load} />
      )}
      {/* Mounted only once the saved list is in, so the editor never starts from the defaults by mistake. */}
      {tab === 'prices' && loaded && <PriceListTab catalog={catalog} onSaved={setCatalog} />}
      {tab === 'brochure' && <Brochure agents={agents} catalog={catalog} />}

      {hiring && (
        <HireModal
          agent={hiring}
          businesses={businesses}
          catalog={catalog}
          onClose={() => setHiring(null)}
          onHired={load}
        />
      )}
    </div>
  );
}
