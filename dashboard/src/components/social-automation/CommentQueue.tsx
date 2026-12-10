import { useCallback, useEffect, useState } from 'react';
import { socialAutomationApi } from '../../services/api';
import type { SocialAccount, SocialCommentLog } from '../../types/socialAutomation';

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
  const [items, setItems] = useState<SocialCommentLog[]>([]);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const list = await socialAutomationApi.commentQueue();
    setItems(list);
    setTexts(Object.fromEntries(list.map(c => [c.id, c.replyText ?? ''])));
  }, []);

  useEffect(() => {
    load().catch((err: unknown) => setMessage(err instanceof Error ? err.message : 'Could not load comments'));
  }, [load]);

  const act = async (id: string, job: () => Promise<SocialCommentLog>) => {
    setBusy(id);
    try {
      const done = await job();
      setMessage(done.status === 'success' ? 'Reply sent.' : done.error || 'Done.');
      await load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(null);
    }
  };

  const name = (id?: string | null) => accounts.find(a => a.id === id)?.accountName;

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>Comments waiting for you ({items.length})</h3>
      {message && <p className="sa-help">{message}</p>}
      {!items.length && <p className="sa-help">Nothing is waiting. 🎉</p>}
      {items.map(c => (
        <div key={c.id} className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
          <div className="sa-help">
            {LABEL[c.category ?? 'other'] ?? c.category} · {name(c.accountId) ?? c.platform} ·{' '}
            {new Date(c.createdAt).toLocaleString()}
          </div>
          <div>
            <strong>{c.fromUserName ?? 'Someone'}:</strong> {c.commentText}
          </div>
          {c.error && <div className="sa-help">{c.error}</div>}
          <textarea
            className="form-input"
            rows={2}
            aria-label="Reply"
            placeholder={c.status === 'escalated' ? 'Write your reply…' : ''}
            value={texts[c.id] ?? ''}
            onChange={e => setTexts({ ...texts, [c.id]: e.target.value })}
          />
          {c.category === 'lead' && (
            <p className="sa-help">Sending also sends the one private reply inviting them to DM.</p>
          )}
          <div className="sa-actions">
            <button
              className="btn btn-primary btn-sm"
              disabled={busy === c.id || !texts[c.id]?.trim()}
              onClick={() => void act(c.id, () => socialAutomationApi.sendCommentReply(c.id, texts[c.id]))}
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
