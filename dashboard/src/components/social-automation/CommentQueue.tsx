import { useState } from 'react';
import { useMt } from '../../i18n/marketing';
import type { Mt } from '../../i18n/plainMt';
import { socialAutomationApi } from '../../services/api';
import type { SocialAccount, SocialCommentLog } from '../../types/socialAutomation';
import { LoadError } from '../LoadError';
import { errText, platformName } from './socialLogic';
import { useLoad } from './useLoad';

const labels = (mt: Mt): Record<string, string> => ({
  question: mt('❓ Question'),
  compliment: mt('💛 Compliment'),
  complaint: mt('⚠ Complaint'),
  lead: mt('💰 Price / order'),
  spam: mt('🚫 Spam'),
  abusive: mt('🚫 Abusive'),
  other: mt('Other'),
});

/** Drafted replies waiting for approval, and comments a person must answer. Each is answered once only. */
export function CommentQueue({ accounts }: { accounts: SocialAccount[] }) {
  const mt = useMt();
  const {
    data: items,
    error: loadError,
    reload,
  } = useLoad(socialAutomationApi.commentQueue, mt('Could not load comments'));
  // Only what a person typed; until then the box shows the suggested reply.
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const act = async (id: string, job: () => Promise<SocialCommentLog>) => {
    setBusy(id);
    try {
      const done = await job();
      const sent = done.error ? mt('Reply sent, but: {{reason}}', { reason: done.error }) : mt('Reply sent.');
      setMessage(done.status === 'success' ? sent : done.error || mt('Done.'));
    } catch (err) {
      setMessage(errText(err, mt('Something went wrong')));
    }
    await reload();
    setBusy(null);
  };

  const textOf = (c: SocialCommentLog) => texts[c.id] ?? c.replyText ?? '';
  const name = (id?: string | null) => accounts.find(a => a.id === id)?.accountName;

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>
        {items ? mt('Comments waiting for you ({{n}})', { n: items.length }) : mt('Comments waiting for you')}
      </h3>
      {message && (
        <p className="sa-help" role="status">
          {message}
        </p>
      )}
      {loadError && <LoadError message={loadError} onRetry={() => void reload()} />}
      {!items && !loadError && <p className="sa-help">{mt('Loading…')}</p>}
      {items?.length === 0 && <p className="sa-help">{mt('Nothing is waiting. 🎉')}</p>}
      {items?.map(c => (
        <div key={c.id} className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
          <div className="sa-help">
            {labels(mt)[c.category ?? 'other'] ?? c.category} · {name(c.accountId) ?? platformName(c.platform)} ·{' '}
            {new Date(c.createdAt).toLocaleString()}
          </div>
          <div>
            <strong>{c.fromUserName ?? mt('Someone')}:</strong> {c.commentText}
          </div>
          {c.error && <div className="sa-help">{c.error}</div>}
          <textarea
            className="form-input"
            rows={2}
            aria-label={
              c.fromUserName ? mt('Reply to {{name}}', { name: c.fromUserName }) : mt('Reply to this comment')
            }
            placeholder={c.status === 'escalated' ? mt('Write your reply…') : ''}
            value={textOf(c)}
            onChange={e => setTexts({ ...texts, [c.id]: e.target.value })}
          />
          {c.category === 'lead' && (
            <p className="sa-help">{mt('Sending also sends the one private reply inviting them to DM.')}</p>
          )}
          <div className="sa-actions">
            <button
              className="btn btn-primary btn-sm"
              disabled={busy === c.id || !textOf(c).trim()}
              onClick={() => void act(c.id, () => socialAutomationApi.sendCommentReply(c.id, textOf(c)))}
            >
              {mt('Send reply')}
            </button>
            <button
              className="btn btn-secondary btn-sm"
              disabled={busy === c.id}
              onClick={() => void act(c.id, () => socialAutomationApi.dismissComment(c.id))}
            >
              {mt('Dismiss')}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
