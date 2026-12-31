import { useCallback, useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { socialAutomationApi } from '../../services/api';
import type { AgentSettings, SocialAccount } from '../../types/socialAutomation';
import { LoadError } from '../LoadError';
import { errText, platformName } from './socialLogic';
import { useLoad } from './useLoad';

/** Per-account comment agent switch, reply mode, knowledge base and lead replies. */
export function CommentAgentSettings({ accounts }: { accounts: SocialAccount[] }) {
  const mt = useMt();
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');
  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>{mt('Comment agent settings')}</h3>
      {accounts.length > 1 && (
        <select value={accountId} onChange={e => setAccountId(e.target.value)} aria-label={mt('Account')}>
          {accounts.map(a => (
            <option key={a.id} value={a.id}>
              {a.accountName} ({platformName(a.platform)})
            </option>
          ))}
        </select>
      )}
      <SettingsForm key={accountId} accountId={accountId} />
    </div>
  );
}

/** One account's form; keyed by account, so one account's answers never show or save on another. */
function SettingsForm({ accountId }: { accountId: string }) {
  const mt = useMt();
  const {
    data: settings,
    setData: setSettings,
    error,
    reload,
  } = useLoad<AgentSettings>(
    useCallback(() => socialAutomationApi.agentSettings(accountId), [accountId]),
    mt('Could not load the settings'),
  );
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (!settings) {
    return error ? (
      <LoadError message={error} onRetry={() => void reload()} />
    ) : (
      <p className="sa-help">{mt('Loading…')}</p>
    );
  }

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const saved = await socialAutomationApi.saveAgentSettings(accountId, settings);
      setSettings(now => (now === settings ? saved : now)); // keeps what was typed while saving
      setMessage(mt('Saved.'));
    } catch (err) {
      setMessage(errText(err, mt('Could not save')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={!!settings.commentAgent}
          onChange={e => setSettings({ ...settings, commentAgent: e.target.checked })}
        />
        {mt('Use the comment agent on this account (instead of the auto-reply rules)')}
      </label>
      <label>
        {mt('Replies')}{' '}
        <select
          value={settings.replyMode ?? 'approval'}
          onChange={e => setSettings({ ...settings, replyMode: e.target.value as 'auto' | 'approval' })}
        >
          <option value="approval">{mt('Wait for my approval (safer)')}</option>
          <option value="auto">{mt('Send by themselves')}</option>
        </select>
      </label>
      <label>
        {mt('Knowledge base: the only facts the AI may use')}
        <textarea
          className="form-input"
          rows={6}
          placeholder={mt('Products and prices, opening hours, delivery areas, return policy, how to order, contact…')}
          value={settings.knowledgeBase ?? ''}
          onChange={e => setSettings({ ...settings, knowledgeBase: e.target.value })}
        />
      </label>
      <label>
        {mt('Public reply to price / order questions ({username} is filled in)')}
        <input
          className="form-input"
          placeholder="Thanks {username}! We have sent you the details in DM 📩"
          value={settings.leadReply ?? ''}
          onChange={e => setSettings({ ...settings, leadReply: e.target.value })}
        />
      </label>
      <label>
        {mt('Private reply (the one DM Meta allows per comment)')}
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
        {mt('Hide spam and abusive comments (never deleted; you get an alert)')}
      </label>
      <h4 style={{ margin: '0.5rem 0 0' }}>{mt('DMs')}</h4>
      <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={settings.dmAgent === true}
          onChange={e => setSettings({ ...settings, dmAgent: e.target.checked })}
        />
        {mt('DM agent: answer DMs from the knowledge base and collect name, phone and requirement')}
      </label>
      <p className="sa-help">
        {mt(
          'Only customers who wrote first, within Meta\'s 24-hour window. "Stop", "human", complaints, sensitive topics and questions it can\'t answer hand the chat to you with an alert.',
        )}
      </p>
      <label>
        {mt("Ice breakers (up to 4, one per line; shown before a customer's first message)")}
        <textarea
          rows={4}
          value={(settings.iceBreakers ?? []).join('\n')}
          onChange={e => setSettings({ ...settings, iceBreakers: e.target.value.split('\n').slice(0, 4) })}
        />
      </label>
      <label>
        {mt('Google Sheet ID for DM leads (optional; needs a Google Sheets connection)')}
        <input
          value={settings.leadsSheetId ?? ''}
          onChange={e => setSettings({ ...settings, leadsSheetId: e.target.value.trim() || undefined })}
        />
      </label>
      <p className="sa-help">
        {mt(
          "Complaints are never answered by the agent: you get an alert on the Telegram chat or emails set in the report settings. Questions the knowledge base can't answer come to you too.",
        )}
      </p>
      <div className="sa-actions">
        <button className="btn btn-primary" disabled={saving} onClick={() => void save()}>
          {saving ? mt('Saving…') : mt('Save')}
        </button>
      </div>
      {message && (
        <p className="sa-help" role="status">
          {message}
        </p>
      )}
    </>
  );
}
