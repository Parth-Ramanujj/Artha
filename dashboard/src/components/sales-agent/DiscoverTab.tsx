import { useEffect, useState } from 'react';
import { Search, Square } from 'lucide-react';
import { salesAgentApi } from '../../services/api';
import type { DiscoverJob, DiscoverSource } from '../../types/salesAgent';
import { LocationPicker, type PickedLocation } from './LocationPicker';
import { SearchHistory } from './SearchHistory';

const SOURCES: Array<{ value: DiscoverSource; label: string }> = [
  { value: 'all', label: 'All sources (one after another)' },
  { value: 'osm', label: 'OpenStreetMap (free)' },
  { value: 'tomtom', label: 'TomTom' },
  { value: 'here', label: 'HERE Maps' },
  { value: 'google', label: 'Google Maps (Google key)' },
  { value: 'foursquare', label: 'Foursquare' },
  { value: 'serpapi', label: 'Google Maps via SerpApi' },
  { value: 'apify', label: 'Google Maps via Apify' },
  { value: 'web', label: 'Google web search (SerpApi)' },
  { value: 'outscraper', label: 'Google Maps via Outscraper' },
];
// Google Maps has its own tab, so it is not in the source list.
const labelOf = (v: DiscoverSource) => (v === 'gmaps' ? 'Google Maps' : (SOURCES.find(x => x.value === v)?.label ?? v));

/** One line per source, e.g. "TomTom: 120 found, 40 new · HERE: skipped (no key)". */
function summary(job: DiscoverJob): string {
  const r = job.result;
  const head = r
    ? `Searched "${r.understood.business}" within ${r.understood.radiusKm} km of ${r.understood.place}: ` +
      `found ${r.found}, ${r.added} new (repeats skipped).`
    : `${job.progress} — found ${job.found}, ${job.added} new so far.`;
  const runs = (r?.sources ?? job.sources)
    .map(s => `${labelOf(s.source)}: ${s.error ? `skipped (${s.error})` : `${s.found} found, ${s.added} new`}`)
    .join(' · ');
  const skipped = r?.skippedAreas.length ? ` Areas not found: ${r.skippedAreas.join(', ')}.` : '';
  return [head, r?.notice, runs, skipped].filter(Boolean).join(' ');
}

interface DiscoverTabProps {
  onChange: () => void;
  /** Searches only this source and hides the source picker (the Google Maps tab). */
  fixedSource?: DiscoverSource;
  /** Shown above the form. */
  intro?: React.ReactNode;
}

export function DiscoverTab({ onChange, fixedSource, intro }: DiscoverTabProps) {
  const [query, setQuery] = useState('');
  const [radiusKm, setRadiusKm] = useState(10);
  const [pickedSource, setSource] = useState<DiscoverSource>('osm');
  const source = fixedSource ?? pickedSource;
  const [grid, setGrid] = useState(false);
  const [cellKm, setCellKm] = useState(5);
  const [expand, setExpand] = useState(false);
  const [areas, setAreas] = useState('');
  const [pincodes, setPincodes] = useState('');
  const [loc, setLoc] = useState<PickedLocation>({ country: 'IN', region: null, children: [] });
  const [eachSubArea, setEachSubArea] = useState(false);
  const [job, setJob] = useState<DiscoverJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Bumped while a search runs, so the Searches panel reloads.
  const [refreshKey, setRefreshKey] = useState(0);

  const running = !!job?.running;

  useEffect(() => {
    // Picks up a search that is still running (or just ended) from an earlier visit.
    salesAgentApi
      .discoverStatus()
      .then(setJob)
      .catch(() => undefined);
  }, []);

  // While a search runs in the background, refresh its progress and the list every 3 seconds.
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      salesAgentApi
        .discoverStatus()
        .then(j => {
          setJob(j);
          setRefreshKey(k => k + 1);
          if (!j?.running) onChange();
        })
        .catch((err: Error) => setError(err.message));
    }, 3000);
    return () => window.clearInterval(id);
  }, [running, onChange]);

  const discover = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const areaList = areas
        .split(/[\n,]/)
        .map(a => a.trim())
        .filter(Boolean);
      const pins = pincodes.split(/[\s,]+/).filter(Boolean);
      // Typed pincodes win over a picked area. A picked area (or each area under it) is searched with its own size; otherwise the text says where.
      const picked = pins.length ? [] : eachSubArea && loc.children.length ? loc.children : loc.region ? [loc.region] : [];
      setJob(
        await salesAgentApi.discover({
          query,
          radiusKm,
          source,
          grid,
          cellKm,
          expand,
          country: loc.country,
          areas: pins.length ? [...pins, ...areaList] : !picked.length && areaList.length ? areaList : undefined,
          places: picked.length
            ? picked.map(r => ({ name: r.name, lat: r.lat, lng: r.lng, radiusKm: Math.max(r.radiusKm, 0.5) }))
            : undefined,
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed');
    }
  };

  const stop = () => {
    salesAgentApi
      .stopDiscover()
      .then(setJob)
      .catch((err: Error) => setError(err.message));
  };

  const placePicked = !!pincodes.trim() || !!loc.region || (eachSubArea && loc.children.length > 0);
  const extras = [grid && `grid ${cellKm} km`, expand && 'similar words', areas.trim() && 'area list'].filter(Boolean);
  return (
    <section className="sa-panel">
      {intro}
      <form className="sa-form" onSubmit={discover}>
        <div className="sa-form sa-inline">
          <label className="sa-grow">
            What kind of business?
            <input
              className="input"
              required
              placeholder={placePicked || areas.trim() ? 'e.g. insurance agent' : 'e.g. insurance agent ahmedabad'}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </label>
          {!fixedSource && (
            <label>
              Source
              <select className="input" value={source} onChange={e => setSource(e.target.value as DiscoverSource)}>
                {SOURCES.map(s => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {running ? (
            <button className="btn btn-secondary" type="button" onClick={stop}>
              <Square size={14} /> Stop
            </button>
          ) : (
            <button className="btn btn-primary" type="submit">
              <Search size={14} /> Search
            </button>
          )}
        </div>

        <fieldset>
          <legend>Where?</legend>
          <LocationPicker value={loc} onChange={setLoc} />
          <div className="sa-form sa-inline">
            <label>
              Pincode(s)
              <input
                className="input"
                inputMode="numeric"
                placeholder="e.g. 380015, 380054"
                value={pincodes}
                onChange={e => setPincodes(e.target.value)}
              />
            </label>
            {!placePicked && (
              <label className="sa-narrow">
                Radius (km)
                <input
                  className="input"
                  type="number"
                  min={1}
                  value={radiusKm}
                  onChange={e => setRadiusKm(Number(e.target.value))}
                />
              </label>
            )}
            {loc.children.length > 0 && (
              <label className="sa-check">
                <input type="checkbox" checked={eachSubArea} onChange={e => setEachSubArea(e.target.checked)} />
                Search each of the {loc.children.length} areas in {loc.region?.name ?? 'the country'} one by one (finds
                the most)
              </label>
            )}
          </div>
          <p className="sa-help">
            {placePicked
              ? pincodes.trim()
                ? 'Each pincode is searched across its own area, no radius needed.'
                : 'The picked area sets the size of the search, no radius needed.'
              : 'Pick a state, district or town above, enter pincodes, or type the place in the box: "dentist in Bopal".'}
          </p>
        </fieldset>

        <details className="sa-more">
          <summary>More options{extras.length ? `: ${extras.join(', ')}` : ''}</summary>
          <div className="sa-form">
            <div className="sa-form sa-inline">
              <label className="sa-check">
                <input type="checkbox" checked={grid} onChange={e => setGrid(e.target.checked)} />
                Grid search: split the area into small cells (finds far more, uses more searches)
              </label>
              <label className="sa-narrow">
                Cell size (km)
                <input
                  className="input"
                  type="number"
                  min={1}
                  value={cellKm}
                  disabled={!grid}
                  onChange={e => setCellKm(Number(e.target.value))}
                />
              </label>
            </div>
            <label className="sa-check">
              <input type="checkbox" checked={expand} onChange={e => setExpand(e.target.checked)} />
              Also search similar words (insurance agent → LIC agent, bima agent)
            </label>
            <label>
              Areas or pincodes, one after another (one per line or comma separated)
              <textarea
                className="input"
                rows={2}
                placeholder={'Bopal, Satellite, Naranpura\n380015'}
                value={areas}
                onChange={e => setAreas(e.target.value)}
              />
            </label>
            <p className="sa-help">
              "All sources" tries every source and moves on when one runs out. "Google web search" finds businesses with
              a website but no map listing. A business already found is never added twice.
            </p>
          </div>
        </details>
      </form>
      <p className="sa-help">
        Searches run in the background, so you can leave this page and come back. With a lead limit, each new business
        counts as one lead; a search on a paid map that finds nothing new counts as one too.
      </p>
      {job && (job.running || job.result) && <p className="sa-notice">{summary(job)}</p>}
      {(error || job?.error) && (
        <p className="sa-error" role="alert">
          {error || job?.error}
        </p>
      )}
      <SearchHistory refreshKey={refreshKey} />
    </section>
  );
}
