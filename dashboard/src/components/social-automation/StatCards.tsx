import type { ReactNode } from 'react';
import { Clock, MessageCircle, Share2 } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import type { SocialOverview } from '../../types/socialAutomation';
import { PlatformIcon } from './PlatformIcon';
import { platformName } from './socialLogic';

function Stat({
  label,
  title,
  className = '',
  children,
}: {
  label: string;
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`sa-stat ${className}`} title={title}>
      <span className="sa-stat-value" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
        {children}
      </span>
      <span className="sa-stat-label">{label}</span>
    </div>
  );
}

/** The numbers on top of the page; a dash until they are loaded, never a made-up zero. */
export function StatCards({ overview }: { overview: SocialOverview | undefined }) {
  const mt = useMt();
  return (
    <section className="sa-stats" aria-label={mt('Social Automation Stats')}>
      <Stat label={mt('Connected Accounts')}>
        <Share2 size={16} aria-hidden="true" /> {overview?.connectedAccounts ?? '—'}
      </Stat>
      <Stat label={mt('Published Posts')} className="ok">
        {overview?.publishedPosts ?? '—'}
      </Stat>
      <Stat label={mt('Scheduled in Queue')}>
        <Clock size={16} aria-hidden="true" /> {overview?.scheduledPosts ?? '—'}
      </Stat>
      <Stat label={mt('Comment Replies Sent')}>
        <MessageCircle size={16} aria-hidden="true" /> {overview?.autoRepliesSent ?? '—'}
      </Stat>
      {(['instagram', 'facebook', 'telegram'] as const).map(p => {
        const m = overview?.messages?.[p];
        if (!m) return null;
        return (
          <Stat
            key={p}
            title={mt('Direct messages in the last 30 days')}
            label={mt('{{platform}} chats, 30 days ({{received}} in, {{sent}} out)', {
              platform: platformName(p),
              received: m.received,
              sent: m.sent,
            })}
          >
            <PlatformIcon platform={p} size={16} /> {m.customers}
          </Stat>
        );
      })}
    </section>
  );
}
