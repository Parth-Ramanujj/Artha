import { useState } from 'react';
import type { SocialAccount } from '../../../types/socialAutomation';
import { CommentsTab } from './CommentsTab';
import { InsightsTab } from './InsightsTab';
import { SettingsTab } from './SettingsTab';
import { SplitTab } from './SplitTab';
import { ToolsTab } from './ToolsTab';

const SECTIONS = [
  { id: 'series', label: 'Split & schedule' },
  { id: 'comments', label: 'Unanswered comments' },
  { id: 'insights', label: 'Insights' },
  { id: 'tools', label: 'Tools' },
  { id: 'settings', label: 'Settings' },
] as const;
type Section = (typeof SECTIONS)[number]['id'];

interface YouTubeStudioProps {
  accounts: SocialAccount[];
  onPostsChanged: () => void;
  onConnect: () => void;
}

export function YouTubeStudio({ accounts, onPostsChanged, onConnect }: YouTubeStudioProps) {
  const channels = accounts.filter(a => a.platform === 'youtube');
  const [accountId, setAccountId] = useState(channels[0]?.id ?? '');
  const [section, setSection] = useState<Section>('series');
  const current = channels.find(c => c.id === accountId) ?? channels[0];

  if (!current) {
    return (
      <div className="social-empty">
        <h3>No YouTube channel connected</h3>
        <p>Connect your channel first, then split videos, schedule series and automate comments here.</p>
        <button className="btn btn-primary btn-sm" onClick={onConnect}>
          Connect YouTube
        </button>
      </div>
    );
  }

  return (
    <div className="sa-panel">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem' }}>
        <nav className="sa-tabs" aria-label="YouTube studio sections">
          {SECTIONS.map(s => (
            <button
              key={s.id}
              className={`sa-tab ${section === s.id ? 'active' : ''}`}
              aria-current={section === s.id}
              onClick={() => setSection(s.id)}
            >
              {s.label}
            </button>
          ))}
        </nav>
        {channels.length > 1 && (
          <select
            className="input"
            style={{ maxWidth: 220 }}
            aria-label="YouTube channel"
            value={current.id}
            onChange={e => setAccountId(e.target.value)}
          >
            {channels.map(c => (
              <option key={c.id} value={c.id}>
                {c.accountName}
              </option>
            ))}
          </select>
        )}
      </div>
      {/* The keys start each tab afresh per channel, so nothing of one channel shows or saves on another. */}
      <div style={{ marginTop: '1rem' }}>
        {section === 'series' && <SplitTab key={current.id} accountId={current.id} onCreated={onPostsChanged} />}
        {section === 'comments' && <CommentsTab />}
        {section === 'insights' && <InsightsTab key={current.id} accountId={current.id} />}
        {section === 'tools' && <ToolsTab key={current.id} accountId={current.id} />}
        {section === 'settings' && <SettingsTab key={current.id} accountId={current.id} />}
      </div>
    </div>
  );
}
