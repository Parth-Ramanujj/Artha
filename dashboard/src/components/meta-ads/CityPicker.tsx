import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import { metaAdsApi } from '../../services/api';
import type { AdLocation } from '../../types/metaAds';

interface Props {
  value: Array<{ key: string; name: string }>;
  onChange: (cities: Array<{ key: string; name: string }>) => void;
}

/** Search Meta's city list and pick several. Empty = all of India. */
export function CityPicker({ value, onChange }: Props) {
  const mt = useMt();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<AdLocation[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (q.trim().length < 2) {
      setResults([]);
      return;
    }
    // Wait until typing pauses, so Meta is not called on every key.
    const timer = window.setTimeout(() => {
      metaAdsApi
        .locations(q)
        .then(r => {
          setResults(r);
          setError(null);
        })
        .catch((err: Error) => setError(err.message));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [q]);

  const add = (l: AdLocation) => {
    if (!value.some(c => c.key === l.key)) onChange([...value, { key: l.key, name: `${l.name}, ${l.region}` }]);
    setQ('');
    setResults([]);
  };

  return (
    <div>
      <label>
        {mt('Cities (leave empty for all of India)')}
        <input
          className="input"
          placeholder={mt('Type a city, e.g. Ahmedabad')}
          value={q}
          onChange={e => setQ(e.target.value)}
        />
      </label>
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {results.length > 0 && (
        <ul className="sa-list" role="listbox" aria-label={mt('Matching cities')}>
          {results.map(l => (
            <li key={l.key}>
              <button type="button" className="btn btn-secondary" onClick={() => add(l)}>
                {l.name}, {l.region} ({l.country})
              </button>
            </li>
          ))}
        </ul>
      )}
      {value.length > 0 && (
        <div className="sa-inline">
          {value.map(c => (
            <span key={c.key} className="sa-chip">
              {c.name}{' '}
              <button
                type="button"
                aria-label={mt('Remove {{name}}', { name: c.name })}
                onClick={() => onChange(value.filter(x => x.key !== c.key))}
              >
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
