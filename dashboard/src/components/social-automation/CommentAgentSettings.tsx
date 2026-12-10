import { useEffect, useState } from 'react';
import { socialAutomationApi } from '../../services/api';
import type { AgentSettings, SocialAccount } from '../../types/socialAutomation';

/** Per-account comment agent switch, reply mode, knowledge base and lead replies. */
export function CommentAgentSettings({ accounts }: { accounts: SocialAccount[] }) {
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');
  const [settings, setSettings] = useState<AgentSettings>({});
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    setMessage(null);
    socialAutomationApi
      .agentSettings(accountId)
      .then(setSettings)
      .catch((err: unknown) => setMessage(err instanceof Error ? err.message : 'Could not load settings'));
  }, [accountId]);

  const save = async () => {
    try {
      setSettings(await socialAutomationApi.saveAgentSettings(accountId, settings));
      setMessage('Saved.');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not save');
    }
  };

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>Comment agent settings</h3>
      {accounts.length > 1 && (
        <select value={accountId} onChange={e => setAccountId(e.target.value)} aria-label="Account">
          {accounts.map(a => (
            <option key={a.id} value={a.id}>
              {a.accountName} ({a.platform})
            </option>
          ))}
        </select>
      )}
      <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={!!settings.commentAgent}
          onChange={e => setSettings({ ...settings, commentAgent: e.target.checked })}
        />
        Use the comment agent on this account (instead of the auto-reply rules)
      </label>
      <label>
        Replies{' '}
        <select
          value={settings.replyMode ?? 'approval'}
          onChange={e => setSettings({ ...settings, replyMode: e.target.value as 'auto' | 'approval' })}
        >
          <option value="approval">Wait for my approval (safer)</option>
          <option value="auto">Send by themselves</option>
        </select>
      </label>
      <label>
        Knowledge base: the only facts the AI may use
        <textarea
          className="form-input"
          rows={6}
          placeholder={'Products and prices, opening hours, delivery areas, return policy, how to order, contact…'}
          value={settings.knowledgeBase ?? ''}
          onChange={e => setSettings({ ...settings, knowledgeBase: e.target.value })}
        />
      </label>
      <label>
        Public reply to price / order questions ({'{username}'} is filled in)
        <input
          className="form-input"
          placeholder="Thanks {username}! We have sent you the details in DM 📩"
          value={settings.leadReply ?? ''}
          onChange={e => setSettings({ ...settings, leadReply: e.target.value })}
        />
      </label>
      <label>
        Private reply (the one DM Meta allows per comment)
        <textarea
          className="form-input"
          rows={2}
          placeholder="Hi {username}! Thanks for your interest. Tell us what you are looking for and a person from our team will reply here."
          value={settings.leadDm ?? ''}
          onChange={e => setSettings({ ...settings, leadDm: e.target.value })}
        />
      </label>
      <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={settings.hideSpam !== false}
          onChange={e => setSettings({ ...settings, hideSpam: e.target.checked })}
        />
        Hide spam and abusive comments (never deleted; you get an alert)
      </label>
      <p className="sa-help">
        Complaints are never answered by the agent: you get an alert on the Telegram chat or emails set in the report
        settings. Questions the knowledge base can't answer come to you too.
      </p>
      <div className="sa-actions">
        <button className="btn btn-primary" onClick={() => void save()}>
          Save
        </button>
      </div>
      {message && <p className="sa-help">{message}</p>}
    </div>
  );
}
