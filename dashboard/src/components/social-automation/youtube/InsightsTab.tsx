import { useCallback, useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { youtubeStudioApi } from '../../../services/api';
import type { YoutubeStats } from '../../../types/youtubeStudio';
import { LoadError } from '../../LoadError';

const n = (v: number) => v.toLocaleString('en-IN');

export function InsightsTab({ accountId }: { accountId: string }) {
  const [stats, setStats] = useState<YoutubeStats | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [sending, setSending] = useState(false);

  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    youtubeStudioApi
      .stats(accountId)
      .then(s => {
        setStats(s);
        setLoadError(null);
      })
      .catch((e: Error) => setLoadError(`Could not load the channel numbers: ${e.message}`));
  }, [accountId]);
  useEffect(load, [load]);

  const sendReport = async () => {
    setSending(true);
    setMessage(null);
    try {
      await youtubeStudioApi.sendReport(accountId);
      setMessage({ ok: true, text: 'Report sent to the owner on WhatsApp' });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : 'Could not send' });
    } finally {
      setSending(false);
    }
  };

  if (!stats)
    return loadError ? <LoadError message={loadError} onRetry={load} /> : <p className="sa-muted">Loading…</p>;
  const { channel, recent, quota } = stats;
  const pct = Math.min(100, Math.round((quota.used / quota.limit) * 100));

  return (
    <div>
      <div className="sa-stats">
        {[
          ['Subscribers', channel.subscribers],
          ['Total views', channel.views],
          ['Videos', channel.videos],
        ].map(([label, value]) => (
          <div key={label} className="sa-stat">
            <span className="sa-stat-value">{n(value as number)}</span>
            <span className="sa-stat-label">{label}</span>
          </div>
        ))}
      </div>

      <div className="social-form-group" style={{ marginTop: '1rem' }}>
        <label htmlFor="yt-quota">
          YouTube quota today: {n(quota.used)} / {n(quota.limit)} units (counted by this server)
        </label>
        <progress id="yt-quota" max={100} value={pct} style={{ width: '100%' }} />
        <span className="sa-help">
          One upload ≈ 1,600 units, a reply or moderation 50, a read 1. It resets at midnight Pacific time.
        </span>
      </div>

      <h4>Latest videos</h4>
      <table className="social-table">
        <thead>
          <tr>
            <th>Video</th>
            <th>Views</th>
            <th>Likes</th>
            <th>Comments</th>
          </tr>
        </thead>
        <tbody>
          {recent.map(v => (
            <tr key={v.id}>
              <td>
                <a href={`https://youtu.be/${v.id}`} target="_blank" rel="noreferrer">
                  {v.title}
                </a>
              </td>
              <td>{n(v.views)}</td>
              <td>{n(v.likes)}</td>
              <td>{n(v.comments)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {message && (
        <div className={message.ok ? 'sa-help' : 'sa-error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </div>
      )}
      <div className="sa-actions">
        <button className="btn btn-secondary" disabled={sending} onClick={sendReport}>
          <Send size={14} /> {sending ? 'Sending…' : 'Send weekly report now'}
        </button>
      </div>
    </div>
  );
}
