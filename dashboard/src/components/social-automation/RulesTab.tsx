import { Plus, Sparkles, Trash2 } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import type { SocialCommentRule } from '../../types/socialAutomation';
import { PlatformIcon } from './PlatformIcon';
import { matchLabels, parseList, platformName } from './socialLogic';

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
  const mt = useMt();
  return (
    <div className="sa-panel">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>{mt('Auto-Reply Rules ({{n}})', { n: rules.length })}</h3>
          <p className="sa-help" style={{ marginTop: '0.2rem' }}>
            {mt(
              'When people comment on your posts, reply automatically with your own texts (💬) or AI, and send a private message.',
            )}
          </p>
        </div>
        <button className="btn btn-primary" onClick={onNew}>
          <Plus size={14} /> {mt('New Rule')}
        </button>
      </div>

      {rules.length === 0 ? (
        <div className="social-empty">
          <Sparkles size={36} />
          <h3>{mt('No rules configured yet')}</h3>
          <p>{mt('Create a rule to answer comments containing keywords like "price", "info", or "details".')}</p>
          <button className="btn btn-primary btn-sm" onClick={onNew}>
            <Plus size={14} /> {mt('Add First Rule')}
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
                    {platformName(rule.platform, mt)}
                  </span>
                  {rule.name}
                </h4>

                <div className="sa-actions">
                  <button
                    className={`btn btn-sm ${rule.enabled ? 'btn-secondary' : 'btn-danger'}`}
                    title={rule.enabled ? mt('Pause this rule') : mt('Turn this rule on')}
                    onClick={() => onToggle(rule)}
                  >
                    {rule.enabled ? mt('Active') : mt('Paused')}
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    aria-label={mt('Delete rule {{name}}', { name: rule.name })}
                    title={mt('Delete rule')}
                    onClick={() => onDelete(rule.id)}
                  >
                    <Trash2 size={12} color="#ef4444" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="social-rule-tags">
                <span className="social-tag">
                  <strong>{mt('Replies to:')}</strong>{' '}
                  {rule.appliesTo === 'dms'
                    ? mt('DMs only')
                    : rule.appliesTo === 'both'
                      ? mt('Comments + DMs')
                      : mt('Comments')}
                </span>
                <span className="social-tag">
                  <strong>{mt('Match:')}</strong> {matchLabels(mt)[rule.matchType]}
                  {rule.matchType !== 'all' && ` (${parseList(rule.keywords).join(', ')})`}
                </span>
                {rule.useAi && <span className="social-tag ai">{mt('🤖 AI Smart Reply ON')}</span>}
                {rule.autoDm && <span className="social-tag dm">{mt('✉️ Private DM ON')}</span>}
                <span className="social-tag">{mt('⏱️ {{n}}s Delay', { n: rule.delaySeconds })}</span>
                <span className="social-tag">{mt('🎯 Triggered: {{n}} times', { n: rule.triggerCount || 0 })}</span>
              </div>

              <div className="social-rule-reply-preview">
                <div
                  style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '0.2rem' }}
                >
                  {mt('REPLY TEMPLATES:')}
                </div>
                {parseList(rule.replyTemplates).join(' / ') ||
                  (rule.useAi ? mt('AI-written reply') : mt('No public reply'))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
