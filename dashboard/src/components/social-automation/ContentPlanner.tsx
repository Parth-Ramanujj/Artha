import { useCallback, useEffect, useState } from 'react';
import { socialAutomationApi } from '../../services/api';
import type { ContentPlan } from '../../types/socialAutomation';

const nextMonth = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const TYPE_LABEL = { FEED: 'Post', REELS: 'Reel', STORY: 'Story' } as const;

/** Monthly content calendar: AI plan from the profile, festival days and what worked before. */
export function ContentPlanner({ accountId, onPick }: { accountId: string; onPick: (topic: string) => void }) {
  const [month, setMonth] = useState(nextMonth);
  const [perWeek, setPerWeek] = useState(4);
  const [plan, setPlan] = useState<ContentPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setPlan(await socialAutomationApi.contentPlan(accountId, month));
  }, [accountId, month]);

  useEffect(() => {
    load().catch((err: unknown) => setMessage(err instanceof Error ? err.message : 'Could not load the plan'));
  }, [load]);

  const make = async () => {
    setBusy(true);
    setMessage(null);
    try {
      setPlan(await socialAutomationApi.makeContentPlan(accountId, month, perWeek));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not make the plan');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>Monthly content calendar</h3>
      <div className="sa-actions" style={{ alignItems: 'center' }}>
        <input type="month" value={month} onChange={e => setMonth(e.target.value)} aria-label="Month" />
        <label>
          Posts and reels a week{' '}
          <input
            type="number"
            min={1}
            max={14}
            value={perWeek}
            onChange={e => setPerWeek(Number(e.target.value) || 4)}
            style={{ width: '4rem' }}
          />
        </label>
        <button className="btn btn-primary" onClick={() => void make()} disabled={busy}>
          {busy ? 'Planning…' : plan?.items.length ? 'Plan again' : 'Make the plan'}
        </button>
      </div>
      {plan && plan.festivals.length > 0 && (
        <p className="sa-help">Special days this month: {plan.festivals.map(f => `${f.date} ${f.name}`).join(', ')}</p>
      )}
      {message && <p className="sa-help">{message}</p>}
      {plan && plan.items.length > 0 && (
        <table className="social-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Type</th>
              <th>Idea</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {plan.items.map((item, i) => (
              <tr key={i}>
                <td>
                  {item.date} {item.time}
                  {item.festival && <div className="sa-help">🎉 {item.festival}</div>}
                </td>
                <td>{TYPE_LABEL[item.productType]}</td>
                <td>
                  <strong>{item.topic}</strong>
                  <div className="sa-help">{item.idea}</div>
                </td>
                <td>
                  <button className="btn btn-secondary btn-sm" onClick={() => onPick(`${item.topic}. ${item.idea}`)}>
                    Write caption
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
