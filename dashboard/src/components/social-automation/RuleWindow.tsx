import { useId, useState } from 'react';
import { socialAutomationApi } from '../../services/api';
import type { RuleAppliesTo, RuleMatchType } from '../../types/socialAutomation';
import { Modal } from '../Modal';
import { EMPTY_RULE, errText, ruleError, ruleInput, type RuleForm } from './socialLogic';

/** New auto-reply rule. What was typed stays when the window is closed unsaved, and is cleared after saving. */
export function RuleWindow({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const [rule, setRule] = useState<RuleForm>(EMPTY_RULE);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  const close = () => {
    setError(null);
    onClose();
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const input = ruleInput(rule);
    const problem = ruleError(input);
    setError(problem);
    if (problem) return;
    setSaving(true);
    try {
      await socialAutomationApi.createRule(input);
      setRule(EMPTY_RULE);
      onSaved();
    } catch (err) {
      setError(errText(err, 'Could not save the rule'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title="New Auto-Reply Rule"
      footer={
        <div className="sa-actions" style={{ justifyContent: 'flex-end', width: '100%' }}>
          <button type="button" className="btn btn-secondary" onClick={close}>
            Cancel
          </button>
          <button type="submit" form={`${id}-form`} className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save Rule'}
          </button>
        </div>
      }
    >
      <form id={`${id}-form`} onSubmit={e => void save(e)} className="social-modal-form" noValidate>
        {error && (
          <p className="sa-error" role="alert" style={{ margin: 0 }}>
            {error}
          </p>
        )}
        <div className="social-form-group">
          <label htmlFor={`${id}-name`}>Rule Name</label>
          <input
            id={`${id}-name`}
            className="input"
            maxLength={150}
            placeholder="e.g. Price inquiry reply"
            value={rule.name}
            onChange={e => setRule({ ...rule, name: e.target.value })}
          />
        </div>

        <div className="social-form-group">
          <label htmlFor={`${id}-applies`}>Reply to</label>
          <select
            id={`${id}-applies`}
            className="input"
            value={rule.appliesTo}
            onChange={e => setRule({ ...rule, appliesTo: e.target.value as RuleAppliesTo })}
          >
            <option value="comments">Comments on posts</option>
            <option value="dms">Direct messages (Instagram DMs and Messenger)</option>
            <option value="both">Both comments and direct messages</option>
          </select>
          <span className="sa-help">
            For direct messages the reply goes into the chat (Chats → Instagram / Facebook). With AI on, the AI reads
            the last few messages so it answers in context. Meta allows replies within 24 hours of the customer&apos;s
            message.
          </span>
        </div>

        <div className="social-form-row">
          <div className="social-form-group">
            <label htmlFor={`${id}-platform`}>Platform</label>
            <select
              id={`${id}-platform`}
              className="input"
              value={rule.platform}
              onChange={e => setRule({ ...rule, platform: e.target.value as RuleForm['platform'] })}
            >
              <option value="all">All Platforms</option>
              <option value="instagram">Instagram Only</option>
              <option value="facebook">Facebook Only</option>
            </select>
          </div>
          <div className="social-form-group">
            <label htmlFor={`${id}-match`}>Match Type</label>
            <select
              id={`${id}-match`}
              className="input"
              value={rule.matchType}
              onChange={e => setRule({ ...rule, matchType: e.target.value as RuleMatchType })}
            >
              <option value="contains">Contains Keywords</option>
              <option value="exact">Exact Match</option>
              <option value="all">Match All Comments</option>
              <option value="regex">Regex</option>
            </select>
          </div>
        </div>

        {rule.matchType !== 'all' && (
          <div className="social-form-group">
            <label htmlFor={`${id}-keywords`}>Trigger Keywords (comma separated)</label>
            <input
              id={`${id}-keywords`}
              className="input"
              placeholder="e.g. price, cost, rate, details"
              value={rule.keywords}
              onChange={e => setRule({ ...rule, keywords: e.target.value })}
            />
          </div>
        )}

        <div className="social-form-group">
          <label htmlFor={`${id}-replies`}>Reply Templates (one per line for rotation)</label>
          <textarea
            id={`${id}-replies`}
            className="input"
            rows={3}
            placeholder="e.g. Hi {username}! Thanks for asking. Please send us a message for prices."
            value={rule.replyTemplates}
            onChange={e => setRule({ ...rule, replyTemplates: e.target.value })}
          />
        </div>

        <label className="social-checkbox-row">
          <input type="checkbox" checked={rule.useAi} onChange={e => setRule({ ...rule, useAi: e.target.checked })} />
          <span>🤖 AI Powered</span>
        </label>

        {rule.appliesTo !== 'dms' && (
          <label className="social-checkbox-row">
            <input
              type="checkbox"
              checked={rule.autoDm}
              onChange={e => setRule({ ...rule, autoDm: e.target.checked })}
            />
            <span>✉️ Send Private Direct Message (DM)</span>
          </label>
        )}

        {rule.autoDm && rule.appliesTo !== 'dms' && (
          <div className="social-form-group">
            <label htmlFor={`${id}-dm`}>Direct Message (DM) Text</label>
            <input
              id={`${id}-dm`}
              className="input"
              maxLength={1000}
              placeholder="e.g. Hi {username}, thanks for your comment. How can we help?"
              value={rule.autoDmTemplate}
              onChange={e => setRule({ ...rule, autoDmTemplate: e.target.value })}
            />
          </div>
        )}

        <div className="social-form-group">
          <label htmlFor={`${id}-delay`}>Anti-Spam Delay (0-10 seconds, recommended 2-5)</label>
          <input
            id={`${id}-delay`}
            type="number"
            min={0}
            max={10}
            className="input"
            value={rule.delaySeconds}
            onChange={e => setRule({ ...rule, delaySeconds: Number(e.target.value) })}
          />
        </div>
      </form>
    </Modal>
  );
}
