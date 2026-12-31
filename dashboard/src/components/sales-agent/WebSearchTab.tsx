import { useState } from 'react';
import { ExternalLink, Search, UserPlus } from 'lucide-react';
import { salesAgentApi } from '../../services/api';
import type { WebHit, WebPlatform } from '../../types/salesAgent';

const PLATFORMS: Array<{ value: WebPlatform; label: string }> = [
  { value: 'web', label: 'Whole web' },
  { value: 'linkedin', label: 'LinkedIn (people and companies)' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'x', label: 'X (Twitter)' },
  { value: 'reddit', label: 'Reddit' },
];

/** Finds people and businesses on the web or one social platform; a hit that lists a phone or email can become a prospect. */
export function WebSearchTab({ onChange }: { onChange: () => void }) {
  const [query, setQuery] = useState('');
  const [platform, setPlatform] = useState<WebPlatform>('linkedin');
  const [place, setPlace] = useState('');
  const [hits, setHits] = useState<WebHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setHits(await salesAgentApi.webSearch(query, platform, place));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setBusy(false);
    }
  };

  const addProspect = async (h: WebHit) => {
    setError(null);
    try {
      const res = await salesAgentApi.addProspects([
        { name: h.title.slice(0, 200), phone: h.phones[0], email: h.emails[0], notes: h.url.slice(0, 1000) },
      ]);
      setAdded(s => new Set(s).add(h.url));
      setNotice(res.added ? `Added ${h.title} to Prospects.` : `${h.title} is already a prospect.`);
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the prospect');
    }
  };

  return (
    <section className="sa-panel">
      <p className="sa-help">
        Searches public pages of the web or one social platform (no login, no API key), in India only. With a place,
        only pages that name that place are shown. Hits that show a phone number or email can be added to Prospects in
        one click; open the others to find a way to reach them.
      </p>
      <form className="sa-form sa-inline" onSubmit={search}>
        <label className="sa-grow">
          Who are you looking for?
          <input
            className="input"
            required
            maxLength={200}
            placeholder="e.g. dentist"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
        </label>
        <label>
          Place in India
          <input
            className="input"
            maxLength={120}
            placeholder="e.g. Ahmedabad or Bopal, Ahmedabad"
            value={place}
            onChange={e => setPlace(e.target.value)}
          />
        </label>
        <label>
          Where
          <select className="input" value={platform} onChange={e => setPlatform(e.target.value as WebPlatform)}>
            {PLATFORMS.map(p => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          <Search size={14} /> {busy ? 'Searching…' : 'Search'}
        </button>
      </form>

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
      {hits && !hits.length && (
        <p className="sa-muted">
          Nothing found in that place. Try other words, a bigger place (the city instead of the area) or another
          platform.
        </p>
      )}

      {!!hits?.length && (
        <ul className="sa-list">
          {hits.map(h => {
            const reachable = h.phones.length > 0 || h.emails.length > 0;
            return (
              <li key={h.url} className="sa-card">
                <div className="sa-card-head">
                  <strong>{h.title || h.url}</strong>
                  {h.phones.map(p => (
                    <span key={p} className="sa-chip whatsapp">
                      {p}
                    </span>
                  ))}
                  {h.emails.map(m => (
                    <span key={m} className="sa-chip email">
                      {m}
                    </span>
                  ))}
                </div>
                <p className="sa-body sa-muted">{h.snippet.slice(0, 300)}</p>
                <div className="sa-row-actions">
                  <a className="btn btn-secondary" href={h.url} target="_blank" rel="noopener noreferrer">
                    <ExternalLink size={14} /> Open
                  </a>
                  {reachable && (
                    <button
                      className="btn btn-primary"
                      type="button"
                      disabled={added.has(h.url)}
                      onClick={() => addProspect(h)}
                    >
                      <UserPlus size={14} /> {added.has(h.url) ? 'Added' : 'Add as prospect'}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
