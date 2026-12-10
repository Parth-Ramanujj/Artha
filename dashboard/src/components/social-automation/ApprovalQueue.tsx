import { useCallback, useEffect, useState } from 'react';
import { socialAutomationApi } from '../../services/api';
import type { SocialAccount, SocialPost } from '../../types/socialAutomation';

/** Posts waiting for a person: approve, ask for changes, or send the client a one-use approval link. */
export function ApprovalQueue({ accounts, onChanged }: { accounts: SocialAccount[]; onChanged: () => void }) {
  const [posts, setPosts] = useState<SocialPost[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [links, setLinks] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => setPosts(await socialAutomationApi.approvals()), []);

  useEffect(() => {
    load().catch((err: unknown) => setMessage(err instanceof Error ? err.message : 'Could not load approvals'));
  }, [load]);

  const act = async (job: () => Promise<unknown>, done: string) => {
    try {
      await job();
      setMessage(done);
      await load();
      onChanged();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Something went wrong');
    }
  };

  const share = async (id: string) => {
    try {
      const { url } = await socialAutomationApi.approvalLink(id);
      setLinks({ ...links, [id]: url });
      await navigator.clipboard?.writeText(url).catch(() => undefined);
      setMessage('Client link copied. It works once and for 7 days.');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not make the link');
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
      {message && <p className="sa-help">{message}</p>}
      {!posts.length && <p className="sa-help">Nothing is waiting. 🎉</p>}
      {posts.map(post => (
        <div key={post.id} className="sa-panel" style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
          {post.mediaUrl && post.mediaType === 'IMAGE' && (
            <img
              src={post.mediaUrl}
              alt={post.altText ?? ''}
              style={{ width: 120, borderRadius: 6, objectFit: 'cover' }}
            />
          )}
          <div style={{ flex: 1, minWidth: 240, display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            <div className="sa-help">
              {name(post.accountId) || post.platform} ·{' '}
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
              <p className="sa-help">Edit the post in Scheduled Posts; it comes back here for approval.</p>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
