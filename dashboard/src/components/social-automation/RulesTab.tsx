import { Plus, Sparkles, Trash2 } from 'lucide-react';
import type { SocialCommentRule } from '../../types/socialAutomation';
import { PlatformIcon } from './PlatformIcon';
import { MATCH_LABEL, parseList, platformName } from './socialLogic';

export function RulesTab({
  rules,
  onNew,
  onToggle,
  onDelete,
}: {
  rules: SocialCommentRule[];
  onNew: () => void;
  onToggle: (rule: SocialCommentRule) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <div className="sa-panel">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>Auto-Reply Rules ({rules.length})</h3>
          <p className="sa-help" style={{ marginTop: '0.2rem' }}>
            When people comment on your posts, reply automatically with your own texts (💬) or AI, and send a private
            message.
          </p>
        </div>
        <button className="btn btn-primary" onClick={onNew}>
          <Plus size={14} /> New Rule
        </button>
      </div>

      {rules.length === 0 ? (
        <div className="social-empty">
          <Sparkles size={36} />
          <h3>No rules configured yet</h3>
          <p>Create a rule to answer comments containing keywords like "price", "info", or "details".</p>
          <button className="btn btn-primary btn-sm" onClick={onNew}>
            <Plus size={14} /> Add First Rule
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginTop: '0.75rem' }}>
          {rules.map(rule => (
            <div key={rule.id} className="social-rule-card">
              <div className="social-rule-head">
                <h4 className="social-rule-title">
                  <span className={`social-platform-badge ${rule.platform}`}>
                    <PlatformIcon platform={rule.platform} />
                    {platformName(rule.platform)}
                  </span>
                  {rule.name}
                </h4>

                <div className="sa-actions">
                  <button
                    className={`btn btn-sm ${rule.enabled ? 'btn-secondary' : 'btn-danger'}`}
                    title={rule.enabled ? 'Pause this rule' : 'Turn this rule on'}
                    onClick={() => onToggle(rule)}
                  >
                    {rule.enabled ? 'Active' : 'Paused'}
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    aria-label={`Delete rule ${rule.name}`}
                    title="Delete rule"
                    onClick={() => onDelete(rule.id)}
                  >
                    <Trash2 size={12} color="#ef4444" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="social-rule-tags">
                <span className="social-tag">
                  <strong>Replies to:</strong>{' '}
                  {rule.appliesTo === 'dms' ? 'DMs only' : rule.appliesTo === 'both' ? 'Comments + DMs' : 'Comments'}
                </span>
                <span className="social-tag">
                  <strong>Match:</strong> {MATCH_LABEL[rule.matchType]}
                  {rule.matchType !== 'all' && ` (${parseList(rule.keywords).join(', ')})`}
                </span>
                {rule.useAi && <span className="social-tag ai">🤖 AI Smart Reply ON</span>}
                {rule.autoDm && <span className="social-tag dm">✉️ Private DM ON</span>}
                <span className="social-tag">⏱️ {rule.delaySeconds}s Delay</span>
                <span className="social-tag">🎯 Triggered: {rule.triggerCount || 0} times</span>
              </div>

              <div className="social-rule-reply-preview">
                <div
                  style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '0.2rem' }}
                >
                  REPLY TEMPLATES:
                </div>
                {parseList(rule.replyTemplates).join(' / ') || (rule.useAi ? 'AI-written reply' : 'No public reply')}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
