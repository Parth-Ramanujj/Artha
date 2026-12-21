import { useState } from 'react';
import { useMt } from '../../i18n/marketing';
import type { InstagramFoundPost } from '../../types/socialAutomation';

/** One found post: its photo (or the first carousel photo), counts, date and caption. */
export function InstagramPostCard({ post }: { post: InstagramFoundPost }) {
  const mt = useMt();
  const [broken, setBroken] = useState(false);
  const first = post.children[0] ?? post;
  const isVideo = (first.mediaType ?? post.mediaType) === 'VIDEO';
  const src = first.mediaUrl;
  const date = post.timestamp ? new Date(post.timestamp).toLocaleDateString() : '';
  return (
    <li className="ig-finder-card">
      <div className="ig-finder-media">
        {src && !broken ? (
          isVideo ? (
            <video src={src} muted preload="metadata" controls aria-label={mt('Video post')} />
          ) : (
            <img
              src={src}
              alt={(post.caption ?? '').slice(0, 100)}
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setBroken(true)}
            />
          )
        ) : (
          <span className="sa-help">{mt('No preview: open it on Instagram')}</span>
        )}
        {post.children.length > 1 && <span className="ig-finder-badge">1/{post.children.length}</span>}
      </div>
      <p className="sa-help" style={{ margin: 0 }}>
        ❤ {post.likeCount ?? '?'} · 💬 {post.commentsCount ?? '?'} · {post.mediaProductType ?? post.mediaType} · {date}{' '}
        {post.permalink && (
          <a href={post.permalink} target="_blank" rel="noreferrer">
            {mt('open')}
          </a>
        )}
      </p>
      {post.caption && <p className="ig-finder-caption">{post.caption}</p>}
    </li>
  );
}
