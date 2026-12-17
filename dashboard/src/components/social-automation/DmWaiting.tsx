import { useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { socialAutomationApi } from '../../services/api';
import type { SocialAccount } from '../../types/socialAutomation';
import { LoadError } from '../LoadError';
import { errText } from './socialLogic';
import { useLoad } from './useLoad';

/** DM chats the bot handed to a person (answer them in the Inbox), and chats where the customer said stop. */
export function DmWaiting({ accounts }: { accounts: SocialAccount[] }) {
  const mt = useMt();
  const {
    data: items,
    error: loadError,
    reload,
  } = useLoad(socialAutomationApi.dmWaiting, mt('Could not load DM chats'));
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const resume = async (id: string) => {
    setBusy(id);
    try {
      await socialAutomationApi.resumeDmBot(id);
      setMessage(mt('The bot answers this chat again.'));
    } catch (err) {
      setMessage(errText(err, mt('Something went wrong')));
    }
    await reload();
    setBusy(null);
  };

  const name = (id: string) => accounts.find(a => a.id === id)?.accountName ?? '';

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>
        {items ? mt('DM chats with a person ({{n}})', { n: items.length }) : mt('DM chats with a person')}
      </h3>
      <p className="sa-help">
        {mt('Answer these in the Inbox. The bot stays quiet in them until you give them back.')}
      </p>
      {message && (
        <p className="sa-help" role="status">
          {message}
        </p>
      )}
      {loadError && <LoadError message={loadError} onRetry={() => void reload()} />}
      {!items && !loadError && <p className="sa-help">{mt('Loading…')}</p>}
      {items?.length === 0 && <p className="sa-help">{mt('No chat is waiting for a person.')}</p>}
      {items?.map(t => (
        <div key={t.id} className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
          <div className="sa-help">
            {t.mode === 'stopped' ? mt('⛔ Opted out') : mt('🙋 Needs you')} · {t.reason ?? ''} · {name(t.accountId)} ·{' '}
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
                {mt('Give back to the bot')}
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
