import { useState } from 'react';
import { useMt } from '../../i18n/marketing';
import type { SocialAccount } from '../../types/socialAutomation';
import { CaptionTool } from './CaptionTool';
import { ContentPlanner } from './ContentPlanner';
import { ContentProfileForm } from './ContentProfileForm';
import { Competitors } from './Competitors';
import { HashtagSearch } from './HashtagSearch';
import { TrendIdeas } from './TrendIdeas';

/** Brand profile, monthly content calendar, caption packs and brand creatives for an Instagram account. */
export function ContentStudio({ accounts }: { accounts: SocialAccount[] }) {
  const mt = useMt();
  const instagram = accounts.filter(a => a.platform === 'instagram');
  const [accountId, setAccountId] = useState(instagram[0]?.id ?? '');
  const [topic, setTopic] = useState('');

  if (!instagram.length)
    return <div className="sa-panel">{mt('Connect an Instagram account to plan its content.')}</div>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {instagram.length > 1 && (
        <div className="sa-panel">
          <select value={accountId} onChange={e => setAccountId(e.target.value)} aria-label={mt('Instagram account')}>
            {instagram.map(a => (
              <option key={a.id} value={a.id}>
                {a.accountName}
              </option>
            ))}
          </select>
        </div>
      )}
      <ContentProfileForm key={`p-${accountId}`} accountId={accountId} />
      <ContentPlanner key={`c-${accountId}`} accountId={accountId} onPick={setTopic} />
      <TrendIdeas key={`i-${accountId}`} accountId={accountId} onPick={setTopic} />
      <HashtagSearch key={`h-${accountId}`} accountId={accountId} />
      <Competitors key={`b-${accountId}`} accountId={accountId} />
      <CaptionTool key={`t-${accountId}`} accountId={accountId} topic={topic} onTopic={setTopic} />
    </div>
  );
}
