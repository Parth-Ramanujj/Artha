import { useState } from 'react';
import { socialAutomationApi } from '../../services/api';
import type { CompetitorRow } from '../../types/socialAutomation';

const show = (v: number | null | undefined) => (typeof v === 'number' ? v.toLocaleString() : '—');

/** Competitor benchmark from Meta's Business Discovery API: public counts of Business/Creator accounts only. */
export function Competitors({ accountId }: { accountId: string }) {
  const [rows, setRows] = useState<CompetitorRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = async () => {
    setBusy(true);
    setMessage(null);
    try {
      setRows((await socialAutomationApi.competitors(accountId)).competitors);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not load competitors');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>Competitor benchmark</h3>
      <p className="sa-help">
        Add competitor usernames in the brand profile above. Only Business or Creator accounts can be read, and only
        their public numbers.
      </p>
      <div className="sa-actions">
        <button className="btn btn-primary" onClick={() => void load()} disabled={busy}>
          {busy ? 'Loading…' : 'Compare now'}
        </button>
      </div>
      {message && <p className="sa-help">{message}</p>}
      {rows && !rows.length && <p className="sa-help">No competitors saved yet.</p>}
      {rows && rows.length > 0 && (
        <table className="social-table">
          <thead>
            <tr>
              <th>Account</th>
              <th>Followers</th>
              <th>Posts</th>
              <th>Avg likes</th>
              <th>Avg comments</th>
              <th>Engagement %</th>
              <th>Posts / week</th>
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
