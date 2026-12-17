import { useState } from 'react';
import { Edit2 } from 'lucide-react';
import { socialAutomationApi } from '../../services/api';
import type { SocialAccount, SocialPost } from '../../types/socialAutomation';
import { copyToClipboard } from '../../utils/clipboard';
import { LoadError } from '../LoadError';
import { EditPostWindow } from './EditPostWindow';
import { clip, postOutcome, errText, isVideoPost, platformName, type Outcome } from './socialLogic';
import { useLoad } from './useLoad';

/** Posts waiting for a person: approve, ask for changes, or send the client a one-use approval link. */
export function ApprovalQueue({ accounts, onChanged }: { accounts: SocialAccount[]; onChanged: () => void }) {
  const { data: posts, error: loadError, reload } = useLoad(socialAutomationApi.approvals, 'Could not load approvals');
  const [editing, setEditing] = useState<SocialPost | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [links, setLinks] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Outcome | null>(null);

  const act = async (job: () => Promise<unknown>, done: string) => {
    try {
      await job();
      setMessage({ ok: true, text: done });
    } catch (err) {
      setMessage({ ok: false, text: errText(err, 'Something went wrong') });
    }
    onChanged();
    await reload();
  };

  const share = async (id: string) => {
    try {
      const { url } = await socialAutomationApi.approvalLink(id);
      setLinks(old => ({ ...old, [id]: url }));
      const copied = await copyToClipboard(url);
      setMessage({
        ok: true,
        text: `${copied ? 'Client link copied.' : 'Copy the client link below.'} It works once and for 7 days.`,
      });
    } catch (err) {
      setMessage({ ok: false, text: errText(err, 'Could not make the link') });
    }
  };

  const name = (id: string | null) => accounts.find(a => a.id === id)?.accountName ?? '';

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>Approvals</h3>
      <p className="sa-help">
        Posts here do not publish until they are approved. Posts that mention prices, health, guarantees, politics or a
        paid partnership always come here. Editing an approved post sends it back here.
      </p>
      {message && (
        <p className={message.ok ? 'sa-help' : 'sa-error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </p>
      )}
      {loadError && <LoadError message={loadError} onRetry={() => void reload()} />}
      {!posts && !loadError && <p className="sa-help">Loading…</p>}
      {posts?.length === 0 && <p className="sa-help">Nothing is waiting. 🎉</p>}
      {posts?.map(post => (
        <div key={post.id} className="sa-panel" style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
          {post.mediaUrl && !isVideoPost(post) && (
            <img
              src={post.mediaUrl}
              alt={post.altText || `Photo of the post: ${clip(post.caption, 60)}`}
              style={{ width: 120, borderRadius: 6, objectFit: 'cover' }}
            />
          )}
          <div style={{ flex: 1, minWidth: 240, display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            <div className="sa-help">
              {name(post.accountId) || platformName(post.platform)} ·{' '}
              {post.placement === 'story' ? 'Story' : post.mediaType === 'VIDEO' ? 'Reel / video' : 'Post'}
              {post.scheduledAt && ` · ${new Date(post.scheduledAt).toLocaleString()}`}
            </div>
            <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{post.caption}</p>
            {post.approval === 'rejected' ? (
              <div className="sa-error">
                ✋ Changes asked{post.approvedBy ? ` by ${post.approvedBy}` : ''}: {post.approvalNote}
              </div>
            ) : (
              post.approvalNote && <div className="sa-help">⚠ {post.approvalNote}</div>
            )}
            {post.approval === 'pending' && (
              <>
                <input
                  className="form-input"
                  aria-label="What should change?"
                  placeholder="What should change? (needed for Ask for changes)"
                  value={notes[post.id] ?? ''}
                  onChange={e => setNotes({ ...notes, [post.id]: e.target.value })}
                />
                <div className="sa-actions">
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() =>
                      void act(() => socialAutomationApi.decidePost(post.id, 'approve', notes[post.id]), 'Approved.')
                    }
                  >
                    Approve
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    disabled={!notes[post.id]?.trim()}
                    onClick={() =>
                      void act(
                        () => socialAutomationApi.decidePost(post.id, 'reject', notes[post.id]),
                        'Sent back for changes.',
                      )
                    }
                  >
                    Ask for changes
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => void share(post.id)}>
                    Client link
                  </button>
                </div>
                {links[post.id] && (
                  <input className="form-input" readOnly value={links[post.id]} aria-label="Client approval link" />
                )}
              </>
            )}
            {post.approval === 'rejected' && (
              <p className="sa-help">Change the text or the media, and the post comes back here for approval.</p>
            )}
            <div className="sa-actions">
              <button className="btn btn-secondary btn-sm" onClick={() => setEditing(post)}>
                <Edit2 size={12} /> Edit post
              </button>
            </div>
          </div>
        </div>
      ))}
      {editing && (
        <EditPostWindow
          post={editing}
          accountName={name(editing.accountId)}
          onClose={() => setEditing(null)}
          onSaved={post => {
            setEditing(now => (now === editing ? null : now)); // another post may be open by now
            setMessage(postOutcome(post));
            onChanged();
            void reload();
          }}
        />
      )}
    </div>
  );
}
