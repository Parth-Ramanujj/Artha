import { useMt } from '../../i18n/marketing';
import type { SocialAccount } from '../../types/socialAutomation';
import { CommentAgentSettings } from './CommentAgentSettings';
import { CommentQueue } from './CommentQueue';
import { DmWaiting } from './DmWaiting';

/** Comment agent for the client's own Instagram/Facebook posts: settings per account and the reply queue. */
export function CommentAgent({ accounts }: { accounts: SocialAccount[] }) {
  const mt = useMt();
  const meta = accounts.filter(a => a.platform === 'instagram' || a.platform === 'facebook');
  if (!meta.length) return <div className="sa-panel">{mt('Connect an Instagram or Facebook account first.')}</div>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <CommentQueue accounts={meta} />
      <DmWaiting accounts={meta} />
      <CommentAgentSettings accounts={meta} />
    </div>
  );
}
