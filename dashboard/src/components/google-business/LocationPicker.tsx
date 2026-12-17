import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { googleBusinessApi } from '../../services/api';
import type { GbpLocation } from '../../types/googleBusiness';
import { LoadError } from '../LoadError';

interface LocationPickerProps {
  integrationId: string;
  accountName: string;
  locations: GbpLocation[];
  onChange: (accountName: string, locations: GbpLocation[]) => void;
}

/** Picks the Business Profile account, then the locations whose reviews this app manages. */
export function LocationPicker({ integrationId, accountName, locations, onChange }: LocationPickerProps) {
  const [accounts, setAccounts] = useState<Array<{ name: string; accountName: string }> | null>(null);
  const [available, setAvailable] = useState<GbpLocation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const wanted = useRef(accountName);

  const loadAccounts = () => {
    googleBusinessApi
      .accounts(integrationId)
      .then(list => {
        setAccounts(list);
        setAccountsError(null);
        if (!accountName && list.length === 1) onChange(list[0].name, []);
      })
      .catch((err: Error) => setAccountsError(`Could not load your Business Profile accounts: ${err.message}`));
  };
  useEffect(() => {
    loadAccounts();
    // Only when the connection changes (the parent re-mounts this on a new integrationId).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [integrationId]);

  const loadLocations = () => {
    wanted.current = accountName;
    if (!accountName) return;
    setLoading(true);
    setError(null);
    googleBusinessApi
      .locations(integrationId, accountName)
      .then(list => {
        if (wanted.current !== accountName) return; // another account was chosen meanwhile
        setAvailable(list);
        // Refresh saved entries (review links, titles) from what Google returns now.
        const chosen = new Set(locations.map(l => l.name));
        onChange(
          accountName,
          list.filter(l => chosen.has(l.name)),
        );
      })
      .catch((err: Error) => wanted.current === accountName && setError(`Could not load the locations: ${err.message}`))
      .finally(() => wanted.current === accountName && setLoading(false));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(loadLocations, [accountName]);

  const toggle = (loc: GbpLocation, on: boolean) =>
    onChange(accountName, on ? [...locations, loc] : locations.filter(l => l.name !== loc.name));

  return (
    <>
      {accountsError && <LoadError message={accountsError} onRetry={loadAccounts} />}
      {error && <LoadError message={error} onRetry={loadLocations} />}
      {accounts && accounts.length === 0 && (
        <p className="sa-warn">This Google account manages no Business Profile. Connect the account that does.</p>
      )}
      {accounts && accounts.length > 0 && (
        <label>
          Business Profile account
          <select
            className="input"
            value={accountName}
            onChange={e => {
              setAvailable(null);
              setError(null);
              setLoading(false);
              onChange(e.target.value, []);
            }}
          >
            <option value="">Choose…</option>
            {accounts.map(a => (
              <option key={a.name} value={a.name}>
                {a.accountName}
              </option>
            ))}
          </select>
        </label>
      )}
      {accountName && (
        <div>
          <div className="sa-inline">
            <strong>Locations to manage</strong>
            <button type="button" className="btn btn-secondary btn-sm" disabled={loading} onClick={loadLocations}>
              <RefreshCw size={14} /> Reload
            </button>
          </div>
          {loading && <p className="sa-help">Loading locations…</p>}
          {available?.length === 0 && <p className="sa-help">No locations in this account.</p>}
          {available?.map(l => (
            <label key={l.name} className="sa-check">
              <input
                type="checkbox"
                disabled={loading}
                checked={locations.some(x => x.name === l.name)}
                onChange={e => toggle(l, e.target.checked)}
              />
              {l.title} {l.address && <span className="sa-muted">· {l.address}</span>}
            </label>
          ))}
        </div>
      )}
    </>
  );
}
