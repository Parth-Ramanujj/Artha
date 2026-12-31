import { useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { socialAutomationApi } from '../../services/api';
import type { CompetitorRow } from '../../types/socialAutomation';

const show = (v: number | null | undefined) => (typeof v === 'number' ? v.toLocaleString() : '—');

/** Competitor benchmark from Meta's Business Discovery API: public counts of Business/Creator accounts only. */
export function Competitors({ accountId }: { accountId: string }) {
  const mt = useMt();
  const [rows, setRows] = useState<CompetitorRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = async () => {
    setBusy(true);
    setMessage(null);
    try {
      setRows((await socialAutomationApi.competitors(accountId)).competitors);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : mt('Could not load competitors'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>{mt('Competitor benchmark')}</h3>
      <p className="sa-help">
        {mt(
          'Add competitor usernames in the brand profile above. Only Business or Creator accounts can be read, and only their public numbers.',
        )}
      </p>
      <div className="sa-actions">
        <button className="btn btn-primary" onClick={() => void load()} disabled={busy}>
          {busy ? mt('Loading…') : mt('Compare now')}
        </button>
      </div>
      {message && <p className="sa-help">{message}</p>}
      {rows && !rows.length && <p className="sa-help">{mt('No competitors saved yet.')}</p>}
      {rows && rows.length > 0 && (
        <table className="social-table">
          <thead>
            <tr>
              <th>{mt('Account')}</th>
              <th>{mt('Followers')}</th>
              <th>{mt('Posts')}</th>
              <th>{mt('Avg likes')}</th>
              <th>{mt('Avg comments')}</th>
              <th>{mt('Engagement %')}</th>
              <th>{mt('Posts / week')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.username}>
                <td>
                  @{r.username}
                  {r.error && <div className="sa-help">{r.error}</div>}
                </td>
                <td>{show(r.followers)}</td>
                <td>{show(r.posts)}</td>
                <td>{show(r.avgLikes)}</td>
                <td>{show(r.avgComments)}</td>
                <td>{show(r.engagementRate)}</td>
                <td>{show(r.postsPerWeek)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
