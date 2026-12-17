import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCheck } from 'lucide-react';
import { googleBusinessApi } from '../../services/api';
import type { GbpLocation, GbpReview } from '../../types/googleBusiness';
import { LoadError } from '../LoadError';
import { ReviewCard } from './ReviewCard';

const FILTERS = [
  { value: 'pending_review', label: 'Waiting for approval' },
  { value: 'new', label: 'Not answered' },
  { value: 'failed', label: 'Failed to publish' },
  { value: 'replied', label: 'Answered' },
  { value: 'skipped', label: 'Skipped' },
  { value: '', label: 'All' },
];

export function ReviewsTab({ locations, onChange }: { locations: GbpLocation[]; onChange: () => void }) {
  const [status, setStatus] = useState('pending_review');
  const [stars, setStars] = useState(0);
  const [location, setLocation] = useState('');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<GbpReview[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);

  const [loadError, setLoadError] = useState<string | null>(null);
  // The filters the rows on screen belong to.
  const [rowsFor, setRowsFor] = useState('');
  const filters = JSON.stringify([status, stars, location, search]);
  const wanted = useRef(filters);

  const load = useCallback(() => {
    wanted.current = filters;
    googleBusinessApi
      .reviews({ status: status || undefined, stars: stars || undefined, location: location || undefined, search })
      .then(list => {
        if (wanted.current !== filters) return;
        setRows(list);
        setRowsFor(filters);
        setLoadError(null);
      })
      .catch((err: Error) => wanted.current === filters && setLoadError(`Could not load the reviews: ${err.message}`));
  }, [status, stars, location, search, filters]);
  // An action that ends after the filters changed reloads the list on screen, not the one it started from.
  const latestLoad = useRef(load);
  useEffect(() => {
    latestLoad.current = load;
    load();
  }, [load]);

  const current = rowsFor === filters;
  // After a failed load, old rows stay only when they match the filters.
  const shown = current || !loadError ? rows : null;

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      latestLoad.current();
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    }
  };

  // What each reply box holds now, which may be edited and not saved yet.
  const texts = useRef(new Map<string, string>());
  const onText = useCallback((id: string, text: string | null) => {
    if (text === null) texts.current.delete(id);
    else texts.current.set(id, text);
  }, []);

  // Only the replies on this screen: the filters may hide others that nobody has read yet.
  const publishShown = async () => {
    const textOf = (r: GbpReview) => texts.current.get(r.id) ?? r.draft;
    const replies = (rows ?? []).slice(0, 100).filter(r => textOf(r).trim());
    const ids = replies.map(r => r.id);
    if (!ids.length) return setError('There is no reply text to publish.');
    if (!window.confirm(`Publish the ${ids.length} replies shown here on Google?`)) return;
    setPublishing(true);
    setNotice(null);
    await run(async () => {
      // The server publishes its saved drafts, so edits on the screen are saved first.
      for (const r of replies) if (textOf(r) !== r.draft) await googleBusinessApi.saveDraft(r.id, textOf(r));
      const { published, failed } = await googleBusinessApi.publishAll(ids);
      setNotice(
        `${published} published${failed ? `, ${failed} not published. See "Failed to publish", or edit the reply` : ''}.`,
      );
    });
    setPublishing(false);
  };

  return (
    <section className="sa-panel">
      <div className="sa-toolbar">
        <select
          className="input"
          aria-label="Filter by status"
          value={status}
          onChange={e => setStatus(e.target.value)}
        >
          {FILTERS.map(f => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
        <select
          className="input"
          aria-label="Filter by rating"
          value={stars}
          onChange={e => setStars(Number(e.target.value))}
        >
          <option value={0}>All ratings</option>
          {[5, 4, 3, 2, 1].map(s => (
            <option key={s} value={s}>
              {s} star{s > 1 ? 's' : ''}
            </option>
          ))}
        </select>
        {locations.length > 1 && (
          <select
            className="input"
            aria-label="Filter by location"
            value={location}
            onChange={e => setLocation(e.target.value)}
          >
            <option value="">All locations</option>
            {locations.map(l => (
              <option key={l.name} value={l.name}>
                {l.title}
              </option>
            ))}
          </select>
        )}
        <input
          className="input sa-grow"
          type="search"
          aria-label="Search reviews"
          placeholder="Search text or name"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        {status === 'pending_review' && current && !!rows?.length && (
          <button className="btn btn-primary" disabled={publishing} onClick={() => void publishShown()}>
            <CheckCheck size={14} /> {publishing ? 'Publishing…' : `Publish these ${Math.min(rows.length, 100)}`}
          </button>
        )}
      </div>
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {loadError && <LoadError message={loadError} onRetry={load} />}
      {!rows && !loadError && <p className="sa-help">Loading…</p>}
      {shown?.length === 0 && <p className="sa-help">No reviews here.</p>}
      <ul className="sa-list">
        {shown?.map(r => (
          <ReviewCard key={r.id} review={r} run={run} onText={onText} />
        ))}
      </ul>
    </section>
  );
}
