import { GST_RATE, inr, type WorkforceAgent, type WorkforceCatalog } from './agents';
import { useCatalog } from './useCatalog';
import { LoadError } from '../LoadError';
import './Brochure.css';

/** Printable brochure (Ctrl+P → Save as PDF). Also served without login at /brochure to share with customers. */
interface BrochureProps {
  agents: WorkforceAgent[];
  catalog: WorkforceCatalog;
}

/** Public /brochure route: loads the saved price list itself. */
export function PublicBrochure() {
  const { agents, catalog, loaded, failed, reload } = useCatalog();
  if (failed) return <LoadError message="Could not load the prices." onRetry={reload} />;
  return loaded ? <Brochure agents={agents} catalog={catalog} /> : null;
}

export function Brochure({ agents, catalog }: BrochureProps) {
  const team = agents.filter(a => a.id !== 'team');
  const bundle = agents.find(a => a.id === 'team');
  return (
    <article className="brochure">
      <header className="brochure-cover">
        <img src="/artha_logo.png" alt="Artha" className="brochure-logo" />
        <p className="brochure-kicker">Artha AI Workforce</p>
        <h1>Hire AI agents that work for your business 24×7</h1>
        <p>{team.length} trained specialists. No salary, no leave, no training time. Start in one day, pay monthly.</p>
      </header>

      <section aria-labelledby="brochure-agents">
        <h2 id="brochure-agents">Meet your team</h2>
        <div className="brochure-grid">
          {team.map(a => (
            <section key={a.id} className="brochure-agent" style={{ borderTopColor: a.color }}>
              <h3>
                <span aria-hidden="true">{a.emoji}</span> {a.name}
                <small>{a.role}</small>
              </h3>
              <p className="brochure-tagline">{a.tagline}</p>
              <ul>
                {a.highlights.map(h => (
                  <li key={h}>{h}</li>
                ))}
              </ul>
              <p className="brochure-price">
                {inr(a.monthlyPrice)}
                <span>/month</span>
              </p>
              {a.includes && <p className="brochure-includes">{a.includes}</p>}
            </section>
          ))}
        </div>
      </section>

      {bundle && (
        <section className="brochure-bundle" aria-labelledby="brochure-bundle">
          <h2 id="brochure-bundle">
            <span aria-hidden="true">{bundle.emoji}</span> {bundle.name} — {inr(bundle.monthlyPrice)}/month
          </h2>
          <p>
            {bundle.tagline} Worth {inr(team.reduce((s, a) => s + a.monthlyPrice, 0))}/month when hired one by one.
          </p>
        </section>
      )}

      <section aria-labelledby="brochure-plans">
        <h2 id="brochure-plans">Plans</h2>
        <table className="brochure-plans">
          <thead>
            <tr>
              <th>Plan</th>
              <th>Length</th>
              <th>You save</th>
            </tr>
          </thead>
          <tbody>
            {catalog.plans.map(p => (
              <tr key={`${p.label}-${p.days}`}>
                <td>{p.label}</td>
                <td>{p.days} days</td>
                <td>{p.discountPct ? `${p.discountPct}% off` : '—'}</td>
              </tr>
            ))}
            <tr>
              <td>Custom</td>
              <td>Any number of days</td>
              <td>Same discount as the nearest plan</td>
            </tr>
          </tbody>
        </table>
        <p className="brochure-note">
          {catalog.setupFee > 0 && `One-time setup ${inr(catalog.setupFee)}. `}Prices exclude{' '}
          {Math.round(GST_RATE * 100)}% GST. WhatsApp message charges from Meta are paid from your prepaid wallet at
          actual cost.
        </p>
      </section>

      <section aria-labelledby="brochure-how">
        <h2 id="brochure-how">How it works</h2>
        <ol className="brochure-steps">
          <li>Pick the agents you need and a plan.</li>
          <li>We set them up on your WhatsApp, social and Google accounts.</li>
          <li>You get your own login and API key — the agents start working the same day.</li>
        </ol>
      </section>
    </article>
  );
}
