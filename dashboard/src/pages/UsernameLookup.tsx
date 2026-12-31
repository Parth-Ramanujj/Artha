import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, Loader2, ScanSearch } from 'lucide-react';
import {
  usernameLookupApi,
  type UsernameLookupResult,
  type UsernameLookupRow,
  type UsernameLookupScope,
} from '../services/api';
import { PageHeader } from '../components/PageHeader';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { splitByTier, statusColor, statusLabel } from '../utils/usernameLookup';

const SCOPES: { id: UsernameLookupScope; label: string }[] = [
  { id: 'priority', label: 'Priority platforms (fast)' },
  { id: 'all', label: 'Priority + all other sites (slow, a few minutes)' },
  { id: 'secondary', label: 'Only other sites (slow)' },
];

const USERNAME_PATTERN = /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,63}$/;

const card = {
  background: 'var(--bg-secondary)',
  border: '1px solid var(--border)',
  borderRadius: 12,
  padding: 16,
} as const;

function ResultTable({ title, rows, numbered }: { title: string; rows: UsernameLookupRow[]; numbered: boolean }) {
  return (
    <section style={{ ...card, marginTop: 16 }}>
      <h3 style={{ margin: '0 0 12px', fontSize: 15 }}>{title}</h3>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
        <thead>
          <tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}>
            {numbered && <th style={{ padding: '6px 8px', width: 32 }}>#</th>}
            <th style={{ padding: '6px 8px' }}>Platform</th>
            <th style={{ padding: '6px 8px' }}>Status</th>
            <th style={{ padding: '6px 8px' }}>Details</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.site} style={{ borderTop: '1px solid var(--border)' }}>
              {numbered && <td style={{ padding: '8px' }}>{i + 1}</td>}
              <td style={{ padding: '8px', fontWeight: 600 }}>{r.display}</td>
              <td style={{ padding: '8px' }}>
                <span style={{ color: statusColor(r.status), fontWeight: 600 }}>{statusLabel(r.status)}</span>
              </td>
              <td style={{ padding: '8px', color: 'var(--text-secondary)', wordBreak: 'break-word' }}>
                {r.status === 'Claimed' && r.url ? (
                  <a href={r.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--primary)' }}>
                    {r.url} <ExternalLink size={12} aria-hidden="true" />
                  </a>
                ) : (
                  r.note
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function UsernameLookup() {
  const { t } = useTranslation();
  useDocumentTitle(t('nav.usernameLookup'));
  const [username, setUsername] = useState('');
  const [scope, setScope] = useState<UsernameLookupScope>('priority');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<UsernameLookupResult | null>(null);

  const valid = USERNAME_PATTERN.test(username);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || running) return;
    setRunning(true);
    setError(null);
    try {
      setResult(await usernameLookupApi.lookup(username, scope));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const tiers = result ? splitByTier(result.results) : null;

  return (
    <div>
      <PageHeader
        title={t('nav.usernameLookup')}
        subtitle="Check whether a username exists on the priority platforms. Only existence is checked; no profile data is stored."
        icon={<ScanSearch size={22} />}
      />

      <form onSubmit={submit} style={{ ...card, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: '1 1 220px' }}>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Username</span>
          <input
            className="input"
            value={username}
            onChange={e => setUsername(e.target.value.trim())}
            placeholder="e.g. john.doe"
            maxLength={64}
            aria-invalid={username !== '' && !valid}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: '1 1 260px' }}>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>What to check</span>
          <select className="input" value={scope} onChange={e => setScope(e.target.value as UsernameLookupScope)}>
            {SCOPES.map(s => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={!valid || running}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
        >
          {running ? <Loader2 size={16} className="animate-spin" /> : <ScanSearch size={16} />}
          {running ? 'Checking…' : 'Check'}
        </button>
        {username !== '' && !valid && (
          <div role="alert" style={{ width: '100%', fontSize: 13, color: 'var(--error)' }}>
            Use only letters, digits, &quot;_&quot;, &quot;.&quot; and &quot;-&quot; (not starting with &quot;-&quot;).
          </div>
        )}
      </form>

      {error && (
        <div role="alert" style={{ ...card, marginTop: 16, color: 'var(--error)' }}>
          {error}
        </div>
      )}

      {result && tiers && (
        <>
          <p style={{ margin: '16px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
            Results for <strong>{result.username}</strong> · {new Date(result.checkedAt).toLocaleString()}. “Unknown”
            or “Blocked” means the platform did not give a usable answer (rate limit, login wall, outage): check
            it manually.
          </p>
          {tiers.priority.length > 0 && <ResultTable title="Priority" rows={tiers.priority} numbered />}
          {result.scope !== 'priority' && (
            <ResultTable
              title={`Secondary (${tiers.secondary.length} found)`}
              rows={tiers.secondary}
              numbered={false}
            />
          )}
        </>
      )}
    </div>
  );
}
