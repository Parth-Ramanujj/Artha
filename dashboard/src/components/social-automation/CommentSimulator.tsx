import { useId, useState } from 'react';
import { AlertCircle, Bot, CheckCircle2 } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import { socialAutomationApi } from '../../services/api';
import type { SimulateCommentResult } from '../../types/socialAutomation';
import { errText, matchLabels } from './socialLogic';

const caption = { fontSize: '0.75rem', fontWeight: 600, marginBottom: '0.2rem' };
const labelStyle = { display: 'block', marginBottom: '0.25rem' };

/** Which rule a comment would trigger and what it would send. Nothing is sent. */
export function CommentSimulator() {
  const mt = useMt();
  const [comment, setComment] = useState('Hey! What is the price of this product?');
  const [user, setUser] = useState('rahul_patel');
  const [platform, setPlatform] = useState<'instagram' | 'facebook'>('instagram');
  const [result, setResult] = useState<SimulateCommentResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  const run = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(
        await socialAutomationApi.simulateComment({
          commentText: comment,
          fromUserName: user,
          platform,
        }),
      );
    } catch (err) {
      setError(errText(err, mt('The test did not work')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="social-sim-panel">
      <div>
        <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <Bot size={18} color="var(--primary)" /> {mt('Interactive Comment Simulator')}
        </h3>
        <p className="sa-help" style={{ marginTop: '0.2rem' }}>
          {mt('Try any comment to see which rule would answer it, and with what reply or private DM. Nothing is sent.')}
        </p>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem' }}>
        <div>
          <label htmlFor={`${id}-user`} className="sa-muted" style={labelStyle}>
            {mt('Commenter Username')}
          </label>
          <input
            id={`${id}-user`}
            className="input"
            value={user}
            onChange={e => setUser(e.target.value)}
            placeholder={mt('e.g. rohit_mehta')}
          />
        </div>

        <div>
          <label htmlFor={`${id}-platform`} className="sa-muted" style={labelStyle}>
            {mt('Platform')}
          </label>
          <select
            id={`${id}-platform`}
            className="input"
            value={platform}
            onChange={e => setPlatform(e.target.value as 'instagram' | 'facebook')}
          >
            <option value="instagram">Instagram</option>
            <option value="facebook">Facebook</option>
          </select>
        </div>
      </div>

      <div>
        <label htmlFor={`${id}-comment`} className="sa-muted" style={labelStyle}>
          {mt('Comment Text')}
        </label>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <input
            id={`${id}-comment`}
            className="input sa-grow"
            value={comment}
            onChange={e => setComment(e.target.value)}
            placeholder={mt('Type a sample comment...')}
          />
          <button className="btn btn-primary" onClick={() => void run()} disabled={busy || !comment.trim()}>
            <Bot size={14} /> {busy ? mt('Testing...') : mt('Test Automation')}
          </button>
        </div>
      </div>

      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}

      {result && (
        <div className={`social-sim-result ${result.matched ? 'matched' : 'unmatched'}`} role="status">
          {result.matched ? (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: '#10b981', fontWeight: 600 }}>
                <CheckCircle2 size={16} />{' '}
                {mt('Rule Matched: "{{rule}}" ({{match}})', {
                  rule: result.ruleName ?? '',
                  match: matchLabels(mt)[result.matchType ?? ''] ?? result.matchType ?? '',
                })}
              </div>
              <div style={{ margin: '0.5rem 0', fontSize: '0.85rem' }}>
                <strong>{mt('Anti-Spam Delay:')}</strong> ⏱️ {mt('{{n}}s', { n: result.delaySeconds ?? '' })}
              </div>
              <div className="social-rule-reply-preview">
                <div style={{ ...caption, color: 'var(--text-muted)' }}>{mt('PUBLIC REPLY:')}</div>
                {result.generatedReply ? <>💬 &quot;{result.generatedReply}&quot;</> : mt('No public reply')}
              </div>
              {result.willAutoDm && result.dmText && (
                <div className="social-rule-reply-preview" style={{ marginTop: '0.5rem', borderLeftColor: '#3b82f6' }}>
                  <div style={{ ...caption, color: '#3b82f6' }}>{mt('PRIVATE DIRECT MESSAGE (DM):')}</div>
                  ✉️ &quot;{result.dmText}&quot;
                </div>
              )}
            </div>
          ) : (
            <div style={{ color: '#d97706', display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.9rem' }}>
              <AlertCircle size={16} />
              {mt('No active rule matches this comment, so no rule would answer it.')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
