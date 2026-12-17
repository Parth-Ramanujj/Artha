import { useState } from 'react';
import { socialAutomationApi } from '../../services/api';
import type { SocialAccount } from '../../types/socialAutomation';
import { LoadError } from '../LoadError';
import { errText } from './socialLogic';
import { useLoad } from './useLoad';

/** DM chats the bot handed to a person (answer them in the Inbox), and chats where the customer said stop. */
export function DmWaiting({ accounts }: { accounts: SocialAccount[] }) {
  const { data: items, error: loadError, reload } = useLoad(socialAutomationApi.dmWaiting, 'Could not load DM chats');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const resume = async (id: string) => {
    setBusy(id);
    try {
      await socialAutomationApi.resumeDmBot(id);
      setMessage('The bot answers this chat again.');
    } catch (err) {
      setMessage(errText(err, 'Something went wrong'));
    }
    await reload();
    setBusy(null);
  };

  const name = (id: string) => accounts.find(a => a.id === id)?.accountName ?? '';

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>DM chats with a person{items && ` (${items.length})`}</h3>
      <p className="sa-help">Answer these in the Inbox. The bot stays quiet in them until you give them back.</p>
      {message && (
        <p className="sa-help" role="status">
          {message}
        </p>
      )}
      {loadError && <LoadError message={loadError} onRetry={() => void reload()} />}
      {!items && !loadError && <p className="sa-help">Loading…</p>}
      {items?.length === 0 && <p className="sa-help">No chat is waiting for a person.</p>}
      {items?.map(t => (
        <div key={t.id} className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
          <div className="sa-help">
            {t.mode === 'stopped' ? '⛔ Opted out' : '🙋 Needs you'} · {t.reason ?? ''} · {name(t.accountId)} ·{' '}
            {new Date(t.updatedAt).toLocaleString()}
          </div>
          <div>
            <strong>{t.leadName ?? t.threadId}</strong>
            {t.leadPhone && <> · {t.leadPhone}</>}
            {t.requirement && <> · {t.requirement}</>}
          </div>
          {t.mode === 'human' && (
            <div className="sa-actions">
              <button className="btn btn-sm" disabled={busy === t.id} onClick={() => void resume(t.id)}>
                Give back to the bot
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
