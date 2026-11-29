import { useEffect, useState } from 'react';
import { Reply } from 'lucide-react';
import { youtubeStudioApi } from '../../../services/api';
import type { SocialCommentLog } from '../../../types/socialAutomation';

/** Comments no rule answered: reply by hand so no question goes unanswered. */
export function CommentsTab() {
  const [comments, setComments] = useState<SocialCommentLog[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    youtubeStudioApi
      .unanswered()
      .then(setComments)
      .catch(e => setError(e instanceof Error ? e.message : 'Could not load comments'));
  }, []);

  const send = async (c: SocialCommentLog) => {
    setBusy(c.id);
    setError(null);
    try {
      await youtubeStudioApi.reply(c.id, drafts[c.id] ?? '');
      setComments(list => list?.filter(x => x.id !== c.id) ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Reply failed');
    } finally {
      setBusy(null);
    }
  };

  if (!comments) return <p className={error ? 'sa-error' : 'sa-muted'}>{error ?? 'Loading…'}</p>;
  if (!comments.length) return <p className="sa-muted">Every YouTube comment has an answer. 🎉</p>;

  return (
    <div>
      <p className="sa-help">Comments no auto-reply rule answered ({comments.length}). Hidden spam is not listed.</p>
      {error && <div className="sa-error">{error}</div>}
      {comments.map(c => (
        <div key={c.id} className="social-rule-card">
          <div className="social-rule-head">
            <strong>{c.fromUserName ?? 'Someone'}</strong>
            <a href={`https://www.youtube.com/watch?v=${c.postId}&lc=${c.commentId}`} target="_blank" rel="noreferrer">
              {new Date(c.createdAt).toLocaleString()}
            </a>
          </div>
          <p>{c.commentText}</p>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <input
              className="input"
              placeholder="Write a reply…"
              aria-label={`Reply to ${c.fromUserName ?? 'comment'}`}
              value={drafts[c.id] ?? ''}
              onChange={e => setDrafts({ ...drafts, [c.id]: e.target.value })}
            />
            <button
              className="btn btn-primary btn-sm"
              disabled={!drafts[c.id]?.trim() || busy === c.id}
              onClick={() => send(c)}
            >
              <Reply size={13} /> Reply
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
