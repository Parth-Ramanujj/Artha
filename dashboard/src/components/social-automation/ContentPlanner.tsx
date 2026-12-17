import { useCallback, useState } from 'react';
import { socialAutomationApi } from '../../services/api';
import { LoadError } from '../LoadError';
import { errText } from './socialLogic';
import { useLoad } from './useLoad';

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
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const {
    data,
    setData: setPlan,
    error: loadError,
    reload,
  } = useLoad(
    useCallback(() => socialAutomationApi.contentPlan(accountId, month), [accountId, month]),
    'Could not load the plan',
  );
  const plan = data?.month === month ? data : null; // never last month's plan under this month's name

  const make = async () => {
    setBusy(true);
    setMessage(null);
    try {
      setPlan(await socialAutomationApi.makeContentPlan(accountId, month, perWeek));
    } catch (err) {
      setMessage(errText(err, 'Could not make the plan'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>Monthly content calendar</h3>
      <div className="sa-actions" style={{ alignItems: 'center' }}>
        <input
          type="month"
          value={month}
          disabled={busy} // the plan being made belongs to this month
          onChange={e => setMonth(e.target.value)}
          aria-label="Month"
        />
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
      {loadError && <LoadError message={loadError} onRetry={() => void reload()} />}
      {message && (
        <p className="sa-help" role="alert">
          {message}
        </p>
      )}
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
