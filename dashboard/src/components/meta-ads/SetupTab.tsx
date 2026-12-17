import { useCallback, useEffect, useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { metaAdsApi } from '../../services/api';
import type { MetaAdsAccount, MetaAdsPage } from '../../types/metaAds';
import { LoadError } from '../LoadError';

interface Props {
  account: MetaAdsAccount | null;
  onChange: (account: MetaAdsAccount) => void;
}

/** Connect the ad account with a System User token, then choose the Page the ads run as. */
export function SetupTab({ account, onChange }: Props) {
  const mt = useMt();
  const [adAccountId, setAdAccountId] = useState('');
  const [token, setToken] = useState('');
  const [pages, setPages] = useState<MetaAdsPage[] | null>(null);
  const [pagesError, setPagesError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const connected = account?.connected === true;

  const loadPages = useCallback(() => {
    if (!connected) return;
    metaAdsApi
      .pages()
      .then(list => {
        setPages(list);
        setPagesError(null);
      })
      .catch((err: Error) => setPagesError(err.message));
  }, [connected]);
  useEffect(loadPages, [loadPages]);

  const run = async (action: () => Promise<MetaAdsAccount | void>, done: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await action();
      if (res) onChange(res);
      setNotice(res && res.connected && res.warning ? res.warning : done);
    } catch (err) {
      setError(err instanceof Error ? err.message : mt('Something went wrong'));
    } finally {
      setBusy(false);
    }
  };

  const connect = () =>
    run(async () => {
      const res = await metaAdsApi.connect(adAccountId.trim(), token.trim());
      setToken(''); // never keep the token in the page after it is saved
      loadPages(); // a new token can see other Pages
      return res;
    }, mt('Connected. Your ad account is ready.'));

  const choosePage = (pageId: string) => {
    const page = pages?.find(p => p.id === pageId);
    return run(
      () => metaAdsApi.updateSettings({ pageId, instagramUserId: page?.instagram?.id ?? '' }),
      mt('Page saved.'),
    );
  };

  const disconnect = () => {
    if (!window.confirm(mt('Disconnect the ad account? Ads already running on Meta keep running.'))) return;
    void run(async () => {
      await metaAdsApi.disconnect();
      return { connected: false };
    }, mt('Disconnected.'));
  };

  return (
    <section className="sa-panel sa-form" aria-label={mt('Meta Ads setup')}>
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="sa-notice" role="status">
          {notice}
        </p>
      )}

      {connected && (
        <fieldset>
          <legend>{mt('Connected ad account')}</legend>
          <p>
            <b>{account.accountName}</b> ({account.adAccountId}) · {mt('currency {{code}}', { code: account.currency })}
          </p>
          <label>
            {mt('Facebook Page your ads run as')}
            <select
              className="input"
              value={account.pageId ?? ''}
              disabled={busy}
              onChange={e => void choosePage(e.target.value)}
            >
              <option value="">{mt('Choose a Page…')}</option>
              {(pages ?? []).map(p => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.instagram ? ` (Instagram @${p.instagram.username})` : ''}
                </option>
              ))}
            </select>
          </label>
          {pagesError && (
            <LoadError
              message={mt('Could not load your Facebook Pages. {{reason}}', { reason: pagesError })}
              onRetry={loadPages}
            />
          )}
          {pages && (
            <p className="sa-help">
              {pages.length === 0
                ? mt('No Pages found. In Business Settings, assign your Page to the System User, then reload.')
                : mt('If the Page has a linked Instagram account, ads on Instagram show that account.')}
            </p>
          )}
          <div className="sa-inline">
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={disconnect}>
              {mt('Disconnect')}
            </button>
          </div>
        </fieldset>
      )}

      <fieldset>
        <legend>{connected ? mt('Replace the connection') : mt('Connect your Meta ad account')}</legend>
        <label>
          {mt('Ad account ID')}
          <input
            className="input"
            inputMode="numeric"
            placeholder="1234567890"
            value={adAccountId}
            onChange={e => setAdAccountId(e.target.value)}
          />
        </label>
        <label>
          {mt('System User access token')}
          <input
            className="input"
            type="password"
            autoComplete="off"
            placeholder="EAAG…"
            value={token}
            onChange={e => setToken(e.target.value)}
          />
        </label>
        <p className="sa-help">
          {mt('The token is checked with Meta, stored encrypted on your server, and never shown again.')}
        </p>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !adAccountId.trim() || !token.trim()}
          onClick={() => void connect()}
        >
          {busy ? mt('Checking with Meta…') : mt('Connect')}
        </button>
      </fieldset>
    </section>
  );
}
