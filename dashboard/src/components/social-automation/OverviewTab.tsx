import { Bot, MessageCircle, Plus, Send } from 'lucide-react';
import type { ReactNode } from 'react';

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
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {accountCount === 0 && (
        <div className="sa-banner" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <strong>No Accounts Connected</strong>
            <p style={{ margin: '0.25rem 0 0', fontSize: '0.85rem' }}>
              Connect your Instagram Business or Facebook Page to start publishing scheduled posts and auto-replying to
              comments.
            </p>
          </div>
          <button className="btn btn-primary" onClick={onConnect}>
            <Plus size={14} /> Connect Account
          </button>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1rem' }}>
        <div className="sa-panel">
          <h3 style={title}>
            <Send size={16} color="var(--primary)" /> Automated Post Publishing
          </h3>
          <p className="sa-help">
            Schedule posts ahead of time with images, reels, and captions. Artha publishes them at the time you pick.
          </p>
          <div style={actions}>
            <button className="btn btn-secondary btn-sm" onClick={() => onOpen('posts')}>
              View Posts{count(postCount)}
            </button>
            <button className="btn btn-primary btn-sm" onClick={onNewPost}>
              <Plus size={14} /> Create Post
            </button>
          </div>
        </div>

        <div className="sa-panel">
          <h3 style={title}>
            <MessageCircle size={16} color="#ec4899" /> Comment Auto-Reply
          </h3>
          <p className="sa-help">
            When customers comment on your Instagram or Facebook posts, Artha can answer with your own reply texts or
            with AI, and send one private message.
          </p>
          <div style={actions}>
            <button className="btn btn-secondary btn-sm" onClick={() => onOpen('rules')}>
              Manage Rules{count(ruleCount)}
            </button>
            <button className="btn btn-primary btn-sm" onClick={onNewRule}>
              <Plus size={14} /> Add Rule
            </button>
          </div>
        </div>

        <div className="sa-panel">
          <h3 style={title}>
            <Bot size={16} color="#10b981" /> Interactive Simulator
          </h3>
          <p className="sa-help">
            Test your auto-reply rules and AI replies before going live on Instagram or Facebook.
          </p>
          <div style={actions}>
            <button className="btn btn-secondary btn-sm" onClick={() => onOpen('simulator')}>
              Launch Simulator
            </button>
          </div>
        </div>
      </div>

      <div className="sa-panel">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>Latest Activity</h3>
          <button className="btn btn-secondary btn-sm" onClick={() => onOpen('activity')}>
            View All
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
