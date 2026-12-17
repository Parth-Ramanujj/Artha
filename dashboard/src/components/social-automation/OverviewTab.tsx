import { Bot, MessageCircle, Plus, Send } from 'lucide-react';
import type { ReactNode } from 'react';
import { useMt } from '../../i18n/marketing';

const title = { margin: 0, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '0.5rem' };
const actions = { marginTop: 'auto', display: 'flex', gap: '0.5rem' };
const count = (n: number | undefined) => (n === undefined ? '' : ` (${n})`);

/** Start page: what each part does, and the newest activity (`children`). Counts are undefined until loaded. */
export function OverviewTab({
  accountCount,
  postCount,
  ruleCount,
  onConnect,
  onNewPost,
  onNewRule,
  onOpen,
  children,
}: {
  accountCount?: number;
  postCount?: number;
  ruleCount?: number;
  onConnect: () => void;
  onNewPost: () => void;
  onNewRule: () => void;
  onOpen: (tab: 'posts' | 'rules' | 'simulator' | 'activity') => void;
  children: ReactNode;
}) {
  const mt = useMt();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {accountCount === 0 && (
        <div className="sa-banner" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <strong>{mt('No Accounts Connected')}</strong>
            <p style={{ margin: '0.25rem 0 0', fontSize: '0.85rem' }}>
              {mt(
                'Connect your Instagram Business or Facebook Page to start publishing scheduled posts and auto-replying to comments.',
              )}
            </p>
          </div>
          <button className="btn btn-primary" onClick={onConnect}>
            <Plus size={14} /> {mt('Connect Account')}
          </button>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1rem' }}>
        <div className="sa-panel">
          <h3 style={title}>
            <Send size={16} color="var(--primary)" /> {mt('Automated Post Publishing')}
          </h3>
          <p className="sa-help">
            {mt(
              'Schedule posts ahead of time with images, reels, and captions. Artha publishes them at the time you pick.',
            )}
          </p>
          <div style={actions}>
            <button className="btn btn-secondary btn-sm" onClick={() => onOpen('posts')}>
              {mt('View Posts')}
              {count(postCount)}
            </button>
            <button className="btn btn-primary btn-sm" onClick={onNewPost}>
              <Plus size={14} /> {mt('Create Post')}
            </button>
          </div>
        </div>

        <div className="sa-panel">
          <h3 style={title}>
            <MessageCircle size={16} color="#ec4899" /> {mt('Comment Auto-Reply')}
          </h3>
          <p className="sa-help">
            {mt(
              'When customers comment on your Instagram or Facebook posts, Artha can answer with your own reply texts or with AI, and send one private message.',
            )}
          </p>
          <div style={actions}>
            <button className="btn btn-secondary btn-sm" onClick={() => onOpen('rules')}>
              {mt('Manage Rules')}
              {count(ruleCount)}
            </button>
            <button className="btn btn-primary btn-sm" onClick={onNewRule}>
              <Plus size={14} /> {mt('Add Rule')}
            </button>
          </div>
        </div>

        <div className="sa-panel">
          <h3 style={title}>
            <Bot size={16} color="#10b981" /> {mt('Interactive Simulator')}
          </h3>
          <p className="sa-help">
            {mt('Test your auto-reply rules and AI replies before going live on Instagram or Facebook.')}
          </p>
          <div style={actions}>
            <button className="btn btn-secondary btn-sm" onClick={() => onOpen('simulator')}>
              {mt('Launch Simulator')}
            </button>
          </div>
        </div>
      </div>

      <div className="sa-panel">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>{mt('Latest Activity')}</h3>
          <button className="btn btn-secondary btn-sm" onClick={() => onOpen('activity')}>
            {mt('View All')}
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
