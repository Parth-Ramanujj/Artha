import { useState } from 'react';
import { useMt } from '../../i18n/marketing';
import type { SocialPost } from '../../types/socialAutomation';
import { platformName } from './socialLogic';

/** For a post whose publishing was cut off: only a person looking at the account can say whether it went out. */
export function ResolvePost({
  post,
  accountName,
  onResolve,
}: {
  post: SocialPost;
  accountName?: string;
  onResolve: (post: SocialPost, live: boolean) => Promise<void>;
}) {
  const mt = useMt();
  const [busy, setBusy] = useState(false);
  const answer = async (live: boolean) => {
    setBusy(true);
    await onResolve(post, live);
    setBusy(false);
  };
  return (
    <div className="sa-event-fix">
      <strong>
        {accountName
          ? mt('Look at {{name}} first.', { name: accountName })
          : mt('Look at your {{platform}} account first.', { platform: platformName(post.platform) })}
      </strong>{' '}
      {mt(
        'Artha lost the connection while publishing, so this post may already be there. If you say it is not live, it becomes a draft you can publish again.',
      )}
      <div className="sa-actions" style={{ marginTop: '0.4rem' }}>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void answer(true)}>
          {mt('It is live')}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void answer(false)}>
          {mt('It is not live')}
        </button>
      </div>
    </div>
  );
}
