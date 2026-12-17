import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Heart,
  MessageCircle,
  Play,
  Send,
  XCircle,
} from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import type { Mt } from '../../i18n/plainMt';
import type { SocialAccount, SocialCommentLog, SocialCommentRule, SocialPost } from '../../types/socialAutomation';
import { explainError, timeAgo } from './explainError';
import { ResolvePost } from './ResolvePost';
import { canPublishPost, commentEvent, platformName, postEvent, type ActivityText } from './socialLogic';

interface Event extends ActivityText {
  id: string;
  kind: 'post' | 'comment';
  at: string;
  platform: string;
  post?: SocialPost;
  liked?: boolean;
}

const filters = (mt: Mt) =>
  [
    { id: 'all', label: mt('All') },
    { id: 'post', label: mt('Posts') },
    { id: 'comment', label: mt('Comments') },
    { id: 'problem', label: mt('Problems') },
  ] as const;
type Filter = ReturnType<typeof filters>[number]['id'];

const postTime = (p: SocialPost) => {
  if (p.status === 'published') return p.publishedAt || p.updatedAt;
  // A draft or scheduled post with a note was tried just now; without one, nothing happened since it was made.
  return (p.status === 'draft' || p.status === 'scheduled') && !p.error ? p.createdAt : p.updatedAt;
};

const TONE_ICON = { ok: CheckCircle2, warn: AlertCircle, error: XCircle, info: Clock };
const toneLabels = (mt: Mt) => ({
  ok: mt('Done'),
  warn: mt('Needs attention'),
  error: mt('Problem'),
  info: mt('Information'),
});

interface ActivityFeedProps {
  posts: SocialPost[];
  logs: SocialCommentLog[];
  rules: SocialCommentRule[];
  accounts: SocialAccount[];
  onPublish: (postId: string) => void;
  onResolve: (post: SocialPost, live: boolean) => Promise<void>;
  /** Show only the newest few, without filters (Overview). */
  limit?: number;
}

export function ActivityFeed({ posts, logs, rules, accounts, onPublish, onResolve, limit }: ActivityFeedProps) {
  const mt = useMt();
  const [filter, setFilter] = useState<Filter>('all');
  const all: Event[] = [
    ...posts.map(p => ({
      ...postEvent(p, mt),
      id: `p-${p.id}`,
      kind: 'post' as const,
      at: postTime(p),
      platform: p.platform,
      post: p,
    })),
    ...logs.map(l => ({
      ...commentEvent(l, rules, mt),
      id: `c-${l.id}`,
      kind: 'comment' as const,
      at: l.createdAt,
      platform: l.platform,
      liked: l.liked,
    })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const shown = (
    limit
      ? all
      : all.filter(e =>
          filter === 'all' ? true : filter === 'problem' ? e.tone === 'error' || e.tone === 'warn' : e.kind === filter,
        )
  ).slice(0, limit ?? 200);

  return (
    <div className="sa-activity">
      {!limit && (
        <div className="sa-activity-filters" role="group" aria-label={mt('Filter activity')}>
          {filters(mt).map(f => (
            <button
              key={f.id}
              type="button"
              className={`sa-filter ${filter === f.id ? 'active' : ''}`}
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      )}
      {shown.length === 0 ? (
        <p className="sa-help sa-activity-empty">
          {filter === 'problem'
            ? mt('No problems. Everything that ran went through fine.')
            : mt(
                'Nothing has happened yet. Publish a post or wait for a comment, and it will show up here within seconds.',
              )}
        </p>
      ) : (
        <ol className="sa-activity-list">
          {shown.map(e => {
            const Icon = TONE_ICON[e.tone];
            const KindIcon = e.kind === 'post' ? Send : e.liked ? Heart : MessageCircle;
            const post = e.post;
            const link = post?.status === 'published' ? post.permalink : null;
            const retry = !!post && canPublishPost(post);
            const help = e.error ? explainError(e.error, mt, platformName(e.platform)) : null;
            return (
              <li key={e.id} className={`sa-event ${e.tone}`}>
                <Icon size={18} className="sa-event-icon" aria-label={toneLabels(mt)[e.tone]} />
                <div className="sa-event-body">
                  <div className="sa-event-head">
                    <KindIcon size={13} aria-hidden="true" />
                    <strong>{e.title}</strong>
                    <time dateTime={e.at} title={new Date(e.at).toLocaleString()}>
                      {timeAgo(e.at, undefined, mt)}
                    </time>
                  </div>
                  {e.lines.map(line => (
                    <p key={line}>{line}</p>
                  ))}
                  {help && (
                    <div className="sa-event-fix">
                      <strong>{help.title}.</strong> {help.fix}
                      <details>
                        <summary>{mt('Technical details')}</summary>
                        <code>{e.error}</code>
                      </details>
                    </div>
                  )}
                  {post?.status === 'unknown' && (
                    <ResolvePost
                      post={post}
                      accountName={accounts.find(a => a.id === post.accountId)?.accountName}
                      onResolve={onResolve}
                    />
                  )}
                  {(link || retry) && (
                    <div className="sa-actions">
                      {link && (
                        <a href={link} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm">
                          <ExternalLink size={12} /> {mt('View post')}
                        </a>
                      )}
                      {retry && (
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => onPublish(post.id)}>
                          <Play size={12} /> {e.tone === 'error' ? mt('Try again') : mt('Publish now')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {!limit && (
        <p className="sa-help sa-activity-foot">
          {mt('Shows the latest posts and the latest 100 comments. Updates by itself every 20 seconds.')}
        </p>
      )}
    </div>
  );
}
