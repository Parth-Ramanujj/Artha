import { useState } from 'react';
import { socialAutomationApi } from '../../services/api';
import type { SocialAccount, SocialCommentLog } from '../../types/socialAutomation';
import { LoadError } from '../LoadError';
import { errText, platformName } from './socialLogic';
import { useLoad } from './useLoad';

const LABEL: Record<string, string> = {
  question: '❓ Question',
  compliment: '💛 Compliment',
  complaint: '⚠ Complaint',
  lead: '💰 Price / order',
  spam: '🚫 Spam',
  abusive: '🚫 Abusive',
  other: 'Other',
};

/** Drafted replies waiting for approval, and comments a person must answer. Each is answered once only. */
export function CommentQueue({ accounts }: { accounts: SocialAccount[] }) {
  const {
    data: items,
    error: loadError,
    reload,
  } = useLoad(socialAutomationApi.commentQueue, 'Could not load comments');
  // Only what a person typed; until then the box shows the suggested reply.
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const act = async (id: string, job: () => Promise<SocialCommentLog>) => {
    setBusy(id);
    try {
      const done = await job();
      const sent = done.error ? `Reply sent, but: ${done.error}` : 'Reply sent.';
      setMessage(done.status === 'success' ? sent : done.error || 'Done.');
    } catch (err) {
      setMessage(errText(err, 'Something went wrong'));
    }
    await reload();
    setBusy(null);
  };

  const textOf = (c: SocialCommentLog) => texts[c.id] ?? c.replyText ?? '';
  const name = (id?: string | null) => accounts.find(a => a.id === id)?.accountName;

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>Comments waiting for you{items && ` (${items.length})`}</h3>
      {message && (
        <p className="sa-help" role="status">
          {message}
        </p>
      )}
      {loadError && <LoadError message={loadError} onRetry={() => void reload()} />}
      {!items && !loadError && <p className="sa-help">Loading…</p>}
      {items?.length === 0 && <p className="sa-help">Nothing is waiting. 🎉</p>}
      {items?.map(c => (
        <div key={c.id} className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
          <div className="sa-help">
            {LABEL[c.category ?? 'other'] ?? c.category} · {name(c.accountId) ?? platformName(c.platform)} ·{' '}
            {new Date(c.createdAt).toLocaleString()}
          </div>
          <div>
            <strong>{c.fromUserName ?? 'Someone'}:</strong> {c.commentText}
          </div>
          {c.error && <div className="sa-help">{c.error}</div>}
          <textarea
            className="form-input"
            rows={2}
            aria-label={`Reply to ${c.fromUserName ?? 'this comment'}`}
            placeholder={c.status === 'escalated' ? 'Write your reply…' : ''}
            value={textOf(c)}
            onChange={e => setTexts({ ...texts, [c.id]: e.target.value })}
          />
          {c.category === 'lead' && (
            <p className="sa-help">Sending also sends the one private reply inviting them to DM.</p>
          )}
          <div className="sa-actions">
            <button
              className="btn btn-primary btn-sm"
              disabled={busy === c.id || !textOf(c).trim()}
              onClick={() => void act(c.id, () => socialAutomationApi.sendCommentReply(c.id, textOf(c)))}
            >
              Send reply
            </button>
            <button
              className="btn btn-secondary btn-sm"
              disabled={busy === c.id}
              onClick={() => void act(c.id, () => socialAutomationApi.dismissComment(c.id))}
            >
              Dismiss
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
