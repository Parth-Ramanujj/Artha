import { useEffect, useState } from 'react';
import { EyeOff, Send, Sparkles, Trash2, Undo2 } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import type { Mt } from '../../i18n/plainMt';
import { googleBusinessApi } from '../../services/api';
import type { GbpReview } from '../../types/googleBusiness';

const statusLabels = (mt: Mt): Record<GbpReview['status'], string> => ({
  new: mt('not answered'),
  pending_review: mt('draft ready'),
  replied: mt('answered'),
  failed: mt('failed'),
  skipped: mt('skipped'),
});

/** One review with its draft (editable) or the live answer. */
export function ReviewCard({
  review: r,
  run,
  onText,
}: {
  review: GbpReview;
  run: (fn: () => Promise<unknown>) => Promise<void>;
  /** Tells the list what the reply box holds now; null when the card goes away. */
  onText: (id: string, text: string | null) => void;
}) {
  const mt = useMt();
  const [text, setText] = useState(r.draft);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    onText(r.id, text);
    return () => onText(r.id, null);
  }, [onText, r.id, text]);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    await run(fn);
    setBusy(false);
  };
  const open = r.status !== 'replied';

  return (
    <li className="sa-card">
      <div className="sa-card-head">
        <strong>{r.reviewerName || mt('Google user')}</strong>
        <span aria-label={mt('{{n}} of 5 stars', { n: r.stars })} style={{ color: '#f5a623', letterSpacing: 1 }}>
          {'★'.repeat(r.stars)}
          {'☆'.repeat(5 - r.stars)}
        </span>
        <span className="sa-chip">{statusLabels(mt)[r.status]}</span>
        {r.locationTitle && <span className="sa-chip">{r.locationTitle}</span>}
        {r.reviewedAt && <span className="sa-muted">{new Date(r.reviewedAt).toLocaleString()}</span>}
      </div>
      <p className="sa-body">{r.comment || <em className="sa-muted">{mt('Rating only, no text')}</em>}</p>

      {r.status === 'replied' && (
        <>
          <p className="sa-subject">
            {r.repliedBy === 'autopilot'
              ? mt('Your reply (sent automatically)')
              : r.repliedBy === 'google'
                ? mt('Your reply (sent outside this app)')
                : mt('Your reply')}
          </p>
          <p className="sa-body">{r.replyText}</p>
          <div className="sa-row-actions">
            <button
              className="btn btn-danger btn-sm"
              disabled={busy}
              onClick={() => {
                if (window.confirm(mt('Remove this reply from Google? It is kept here as a draft.'))) {
                  void act(() => googleBusinessApi.deleteReply(r.id));
                }
              }}
            >
              <Trash2 size={14} /> {mt('Remove reply')}
            </button>
          </div>
        </>
      )}

      {open && r.status !== 'skipped' && (
        <>
          <label className="sa-form">
            <span className="sa-subject">{mt('Reply')}</span>
            <textarea
              className="input"
              rows={4}
              value={text}
              placeholder={mt('Write a reply, or let the AI draft one')}
              onChange={e => setText(e.target.value)}
            />
          </label>
          {r.error && <p className="sa-warn">{r.error}</p>}
          <div className="sa-row-actions">
            <button
              className="btn btn-primary btn-sm"
              disabled={busy || !text.trim()}
              onClick={() => void act(() => googleBusinessApi.publish(r.id, text))}
            >
              <Send size={14} /> {mt('Publish on Google')}
            </button>
            <button
              className="btn btn-secondary btn-sm"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const updated = await googleBusinessApi.redraft(r.id);
                  setText(updated.draft);
                })
              }
            >
              <Sparkles size={14} /> {text.trim() ? mt('Rewrite with AI') : mt('Draft with AI')}
            </button>
            {text !== r.draft && text.trim() && (
              <button
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => void act(() => googleBusinessApi.saveDraft(r.id, text))}
              >
                {mt('Save draft')}
              </button>
            )}
            <button
              className="btn btn-secondary btn-sm"
              disabled={busy}
              onClick={() => void act(() => googleBusinessApi.skip(r.id, true))}
            >
              <EyeOff size={14} /> {mt('Skip')}
            </button>
          </div>
        </>
      )}

      {r.status === 'skipped' && (
        <div className="sa-row-actions">
          <button
            className="btn btn-secondary btn-sm"
            disabled={busy}
            onClick={() => void act(() => googleBusinessApi.skip(r.id, false))}
          >
            <Undo2 size={14} /> {mt('Answer after all')}
          </button>
        </div>
      )}
    </li>
  );
}
