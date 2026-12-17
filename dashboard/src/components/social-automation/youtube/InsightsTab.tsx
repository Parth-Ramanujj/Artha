import { useCallback, useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import { youtubeStudioApi } from '../../../services/api';
import type { YoutubeStats } from '../../../types/youtubeStudio';
import { LoadError } from '../../LoadError';

const n = (v: number) => v.toLocaleString('en-IN');

export function InsightsTab({ accountId }: { accountId: string }) {
  const mt = useMt();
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
      .catch((e: Error) => setLoadError(e.message));
  }, [accountId]);
  useEffect(load, [load]);

  const sendReport = async () => {
    setSending(true);
    setMessage(null);
    try {
      await youtubeStudioApi.sendReport(accountId);
      setMessage({ ok: true, text: mt('Report sent to the owner on WhatsApp') });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : mt('Could not send') });
    } finally {
      setSending(false);
    }
  };

  if (!stats)
    return loadError !== null ? (
      <LoadError message={mt('Could not load the channel numbers: {{reason}}', { reason: loadError })} onRetry={load} />
    ) : (
      <p className="sa-muted">{mt('Loading…')}</p>
    );
  const { channel, recent, quota } = stats;
  const pct = Math.min(100, Math.round((quota.used / quota.limit) * 100));

  return (
    <div>
      <div className="sa-stats">
        {[
          [mt('Subscribers'), channel.subscribers],
          [mt('Total views'), channel.views],
          [mt('Videos'), channel.videos],
        ].map(([label, value]) => (
          <div key={label} className="sa-stat">
            <span className="sa-stat-value">{n(value as number)}</span>
            <span className="sa-stat-label">{label}</span>
          </div>
        ))}
      </div>

      <div className="social-form-group" style={{ marginTop: '1rem' }}>
        <label htmlFor="yt-quota">
          {mt('YouTube quota today: {{used}} / {{limit}} units (counted by this server)', {
            used: n(quota.used),
            limit: n(quota.limit),
          })}
        </label>
        <progress id="yt-quota" max={100} value={pct} style={{ width: '100%' }} />
        <span className="sa-help">
          {mt('One upload ≈ 1,600 units, a reply or moderation 50, a read 1. It resets at midnight Pacific time.')}
        </span>
      </div>

      <h4>{mt('Latest videos')}</h4>
      <table className="social-table">
        <thead>
          <tr>
            <th>{mt('Video')}</th>
            <th>{mt('Views')}</th>
            <th>{mt('Likes')}</th>
            <th>{mt('Comments')}</th>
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
          <Send size={14} /> {sending ? mt('Sending…') : mt('Send weekly report now')}
        </button>
      </div>
    </div>
  );
}
