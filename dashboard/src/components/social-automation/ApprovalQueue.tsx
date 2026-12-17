import { useState } from 'react';
import { Edit2 } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import { socialAutomationApi } from '../../services/api';
import type { SocialAccount, SocialPost } from '../../types/socialAutomation';
import { copyToClipboard } from '../../utils/clipboard';
import { LoadError } from '../LoadError';
import { EditPostWindow } from './EditPostWindow';
import { clip, postOutcome, errText, isVideoPost, platformName, type Outcome } from './socialLogic';
import { useLoad } from './useLoad';

/** Posts waiting for a person: approve, ask for changes, or send the client a one-use approval link. */
export function ApprovalQueue({ accounts, onChanged }: { accounts: SocialAccount[]; onChanged: () => void }) {
  const mt = useMt();
  const {
    data: posts,
    error: loadError,
    reload,
  } = useLoad(socialAutomationApi.approvals, mt('Could not load approvals'));
  const [editing, setEditing] = useState<SocialPost | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [links, setLinks] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Outcome | null>(null);

  const act = async (job: () => Promise<unknown>, done: string) => {
    try {
      await job();
      setMessage({ ok: true, text: done });
    } catch (err) {
      setMessage({ ok: false, text: errText(err, mt('Something went wrong')) });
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
        text: copied
          ? mt('Client link copied. It works once and for 7 days.')
          : mt('Copy the client link below. It works once and for 7 days.'),
      });
    } catch (err) {
      setMessage({ ok: false, text: errText(err, mt('Could not make the link')) });
    }
  };

  const name = (id: string | null) => accounts.find(a => a.id === id)?.accountName ?? '';

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>{mt('Approvals')}</h3>
      <p className="sa-help">
        {mt(
          'Posts here do not publish until they are approved. Posts that mention prices, health, guarantees, politics or a paid partnership always come here. Editing an approved post sends it back here.',
        )}
      </p>
      {message && (
        <p className={message.ok ? 'sa-help' : 'sa-error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </p>
      )}
      {loadError && <LoadError message={loadError} onRetry={() => void reload()} />}
      {!posts && !loadError && <p className="sa-help">{mt('Loading…')}</p>}
      {posts?.length === 0 && <p className="sa-help">{mt('Nothing is waiting.')} 🎉</p>}
      {posts?.map(post => (
        <div key={post.id} className="sa-panel" style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
          {post.mediaUrl && !isVideoPost(post) && (
            <img
              src={post.mediaUrl}
              alt={post.altText || mt('Photo of the post: {{text}}', { text: clip(post.caption, 60) })}
              style={{ width: 120, borderRadius: 6, objectFit: 'cover' }}
            />
          )}
          <div style={{ flex: 1, minWidth: 240, display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            <div className="sa-help">
              {name(post.accountId) || platformName(post.platform)} ·{' '}
              {post.placement === 'story' ? mt('Story') : post.mediaType === 'VIDEO' ? mt('Reel / video') : mt('Post')}
              {post.scheduledAt && ` · ${new Date(post.scheduledAt).toLocaleString()}`}
            </div>
            <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{post.caption}</p>
            {post.approval === 'rejected' ? (
              <div className="sa-error">
                {post.approvedBy
                  ? mt('✋ Changes asked by {{name}}: {{note}}', {
                      name: post.approvedBy,
                      note: post.approvalNote ?? '',
                    })
                  : mt('✋ Changes asked: {{note}}', { note: post.approvalNote ?? '' })}
              </div>
            ) : (
              post.approvalNote && <div className="sa-help">⚠ {post.approvalNote}</div>
            )}
            {post.approval === 'pending' && (
              <>
                <input
                  className="form-input"
                  aria-label={mt('What should change?')}
                  placeholder={mt('What should change? (needed for Ask for changes)')}
                  value={notes[post.id] ?? ''}
                  onChange={e => setNotes({ ...notes, [post.id]: e.target.value })}
                />
                <div className="sa-actions">
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() =>
                      void act(
                        () => socialAutomationApi.decidePost(post.id, 'approve', notes[post.id], post.updatedAt),
                        mt('Approved.'),
                      )
                    }
                  >
                    {mt('Approve')}
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    disabled={!notes[post.id]?.trim()}
                    onClick={() =>
                      void act(
                        () => socialAutomationApi.decidePost(post.id, 'reject', notes[post.id], post.updatedAt),
                        mt('Sent back for changes.'),
                      )
                    }
                  >
                    {mt('Ask for changes')}
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => void share(post.id)}>
                    {mt('Client link')}
                  </button>
                </div>
                {links[post.id] && (
                  <input
                    className="form-input"
                    readOnly
                    value={links[post.id]}
                    aria-label={mt('Client approval link')}
                  />
                )}
              </>
            )}
            {post.approval === 'rejected' && (
              <p className="sa-help">
                {mt('Change the text or the media, and the post comes back here for approval.')}
              </p>
            )}
            <div className="sa-actions">
              <button className="btn btn-secondary btn-sm" onClick={() => setEditing(post)}>
                <Edit2 size={12} /> {mt('Edit post')}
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
            setMessage(postOutcome(post, mt));
            onChanged();
            void reload();
          }}
        />
      )}
    </div>
  );
}
