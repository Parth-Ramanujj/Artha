import { Edit2, ExternalLink, Film, Play, Plus, Send, Trash2 } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import type { Mt } from '../../i18n/plainMt';
import type { SocialAccount, SocialPost } from '../../types/socialAutomation';
import { PlatformIcon } from './PlatformIcon';
import { ResolvePost } from './ResolvePost';
import { canEditPost, canPublishPost, clip, isVideoPost, platformName, postStatusLabels } from './socialLogic';

interface PostActions {
  onPublish: (id: string) => void;
  onEdit: (post: SocialPost) => void;
  onDelete: (id: string) => void;
  onResolve: (post: SocialPost, live: boolean) => Promise<void>;
}

const when = (p: SocialPost, mt: Mt) => {
  if (p.publishedAt) return new Date(p.publishedAt).toLocaleString();
  return p.scheduledAt ? new Date(p.scheduledAt).toLocaleString() : mt('No time set');
};

interface Shared extends PostActions {
  accounts: SocialAccount[];
  /** False while the account list could not be loaded: a missing name then says nothing. */
  accountsLoaded: boolean;
}

function PostCard({ post, accounts, accountsLoaded, ...on }: { post: SocialPost } & Shared) {
  const mt = useMt();
  const accountName = accounts.find(a => a.id === post.accountId)?.accountName;
  const pill = <span className={`social-post-status-pill ${post.status}`}>{postStatusLabels(mt)[post.status]}</span>;
  const what = clip(post.caption, 60) || mt('post without a caption');
  return (
    <div className="social-post-card">
      <div className={`social-post-thumb-wrap ${post.mediaUrl ? '' : 'no-media'}`}>
        {post.mediaUrl && isVideoPost(post) && (
          <div className="social-post-video">
            <Film size={36} aria-hidden="true" /> {mt('Video')}
          </div>
        )}
        {post.mediaUrl && !isVideoPost(post) && (
          <img
            key={post.mediaUrl} // a corrected link shows again after onError hid the broken one
            src={post.mediaUrl}
            alt={post.altText || mt('Photo of the post: {{text}}', { text: what })}
            loading="lazy"
            className="social-post-thumb"
            onError={e => {
              e.currentTarget.style.display = 'none';
            }}
          />
        )}
        {pill}
      </div>
      <div className="social-post-body">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
          <span className={`social-platform-badge ${post.platform}`}>
            <PlatformIcon platform={post.platform} />
            {platformName(post.platform)}
          </span>
          <span className="sa-muted" style={{ fontSize: '0.75rem' }}>
            {when(post, mt)}
          </span>
        </div>
        {post.accountId && (accountName || accountsLoaded) && (
          <div className="sa-help">{accountName ?? mt('Account was disconnected')}</div>
        )}

        <p className="social-post-caption">{post.caption}</p>

        {post.status === 'unknown' ? (
          <ResolvePost post={post} accountName={accountName} onResolve={on.onResolve} />
        ) : (
          post.error && (
            <div className={post.status === 'failed' ? 'sa-error' : 'sa-help'} style={{ fontSize: '0.78rem' }}>
              {post.error}
            </div>
          )
        )}
        {post.approval === 'pending' && post.status !== 'published' && (
          <div className="sa-help">
            {post.approvalNote
              ? mt('⏳ Waiting for approval: {{note}}', { note: post.approvalNote })
              : mt('⏳ Waiting for approval')}
          </div>
        )}
        {post.approval === 'rejected' && post.status !== 'published' && (
          <div className="sa-help">{mt('✋ Changes asked: {{note}}', { note: post.approvalNote ?? '' })}</div>
        )}

        <div className="social-post-meta">
          <div className="sa-actions">
            {canPublishPost(post) && (
              <button className="btn btn-secondary btn-sm" onClick={() => on.onPublish(post.id)}>
                <Play size={12} /> {mt('Publish Now')}
              </button>
            )}
            {canEditPost(post) && (
              <button className="btn btn-secondary btn-sm" onClick={() => on.onEdit(post)}>
                <Edit2 size={12} /> {mt('Edit')}
              </button>
            )}
            {post.permalink && (
              <a href={post.permalink} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm">
                <ExternalLink size={12} /> {mt('Open')}
              </a>
            )}
            <button
              className="btn btn-danger btn-sm"
              aria-label={mt('Delete post: {{text}}', { text: what })}
              title={mt('Delete post')}
              onClick={() => on.onDelete(post.id)}
            >
              <Trash2 size={12} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function PostsTab({ posts, onNew, ...shared }: { posts: SocialPost[]; onNew: () => void } & Shared) {
  const mt = useMt();
  return (
    <div className="sa-panel">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>{mt('All Posts ({{n}})', { n: posts.length })}</h3>
          <p className="sa-help" style={{ marginTop: '0.2rem' }}>
            {mt('Drafts, scheduled and published posts on all your accounts')}
          </p>
        </div>
        <button className="btn btn-primary" onClick={onNew}>
          <Plus size={14} /> {mt('New Post')}
        </button>
      </div>

      {posts.length === 0 ? (
        <div className="social-empty">
          <Send size={36} />
          <h3>{mt('No posts scheduled or published')}</h3>
          <p>{mt('Schedule your photo or video post to Instagram Business and Facebook Pages.')}</p>
          <button className="btn btn-primary btn-sm" onClick={onNew}>
            <Plus size={14} /> {mt('Create First Post')}
          </button>
        </div>
      ) : (
        <div className="social-posts-grid" style={{ marginTop: '0.75rem' }}>
          {posts.map(post => (
            <PostCard key={post.id} post={post} {...shared} />
          ))}
        </div>
      )}
    </div>
  );
}
