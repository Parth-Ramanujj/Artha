import { useCallback, useEffect, useState } from 'react';
import { Reply } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import { youtubeStudioApi } from '../../../services/api';
import type { SocialCommentLog } from '../../../types/socialAutomation';
import { LoadError } from '../../LoadError';

/** Comments no rule answered: reply by hand so no question goes unanswered. */
export function CommentsTab() {
  const mt = useMt();
  const [comments, setComments] = useState<SocialCommentLog[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    youtubeStudioApi
      .unanswered()
      .then(list => {
        setComments(list);
        setLoadError(null);
      })
      .catch((e: Error) => setLoadError(e.message));
  }, []);
  useEffect(load, [load]);

  const send = async (c: SocialCommentLog) => {
    setBusy(c.id);
    setError(null);
    try {
      await youtubeStudioApi.reply(c.id, drafts[c.id] ?? '');
      setComments(list => list?.filter(x => x.id !== c.id) ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : mt('Reply failed'));
    } finally {
      setBusy(null);
    }
  };

  if (!comments)
    return loadError !== null ? (
      <LoadError message={mt('Could not load the comments: {{reason}}', { reason: loadError })} onRetry={load} />
    ) : (
      <p className="sa-muted">{mt('Loading…')}</p>
    );
  if (!comments.length) return <p className="sa-muted">{mt('No YouTube comment is waiting for an answer. 🎉')}</p>;

  return (
    <div>
      <p className="sa-help">
        {mt(
          'Comments no auto-reply rule answered ({{n}}). Hidden spam is not listed. YouTube allows keeping a comment for 30 days, so older ones are deleted here.',
          { n: comments.length },
        )}
      </p>
      {error && (
        <div className="sa-error" role="alert">
          {error}
        </div>
      )}
      {comments.map(c => (
        <div key={c.id} className="social-rule-card">
          <div className="social-rule-head">
            <strong>{c.fromUserName ?? mt('Someone')}</strong>
            <a href={`https://www.youtube.com/watch?v=${c.postId}&lc=${c.commentId}`} target="_blank" rel="noreferrer">
              {new Date(c.createdAt).toLocaleString()}
            </a>
          </div>
          <p>{c.commentText}</p>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <input
              className="input"
              placeholder={mt('Write a reply…')}
              aria-label={
                c.fromUserName != null ? mt('Reply to {{name}}', { name: c.fromUserName }) : mt('Reply to comment')
              }
              value={drafts[c.id] ?? ''}
              onChange={e => setDrafts({ ...drafts, [c.id]: e.target.value })}
            />
            <button
              className="btn btn-primary btn-sm"
              disabled={!drafts[c.id]?.trim() || busy === c.id}
              onClick={() => send(c)}
            >
              <Reply size={13} /> {mt('Reply')}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
