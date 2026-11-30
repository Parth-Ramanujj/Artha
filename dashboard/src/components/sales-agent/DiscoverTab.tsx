import { useCallback, useEffect, useState } from 'react';
import { Search, Square } from 'lucide-react';
import { salesAgentApi } from '../../services/api';
import type { DiscoverJob, DiscoverSource, SalesCompany } from '../../types/salesAgent';
import { LocationPicker, type PickedLocation } from './LocationPicker';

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
const labelOf = (v: DiscoverSource) => SOURCES.find(x => x.value === v)?.label ?? v;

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
  return [head, runs, skipped].filter(Boolean).join(' ');
}

export function DiscoverTab({ onChange }: { onChange: () => void }) {
  const [query, setQuery] = useState('');
  const [radiusKm, setRadiusKm] = useState(10);
  const [source, setSource] = useState<DiscoverSource>('osm');
  const [grid, setGrid] = useState(false);
  const [cellKm, setCellKm] = useState(5);
  const [expand, setExpand] = useState(false);
  const [areas, setAreas] = useState('');
  const [loc, setLoc] = useState<PickedLocation>({ country: 'IN', region: null, children: [] });
  const [eachSubArea, setEachSubArea] = useState(false);
  const [job, setJob] = useState<DiscoverJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [companies, setCompanies] = useState<SalesCompany[] | null>(null);

  const load = useCallback(() => {
    salesAgentApi
      .companies()
      .then(setCompanies)
      .catch((err: Error) => setError(err.message));
  }, []);

  const running = !!job?.running;

  useEffect(() => {
    load();
    // Picks up a search that is still running (or just ended) from an earlier visit.
    salesAgentApi
      .discoverStatus()
      .then(setJob)
      .catch(() => undefined);
  }, [load]);

  // While a search runs in the background, refresh its progress and the list every 3 seconds.
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      salesAgentApi
        .discoverStatus()
        .then(j => {
          setJob(j);
          load();
          if (!j?.running) onChange();
        })
        .catch((err: Error) => setError(err.message));
    }, 3000);
    return () => window.clearInterval(id);
  }, [running, load, onChange]);

  const discover = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const areaList = areas
        .split(/[\n,]/)
        .map(a => a.trim())
        .filter(Boolean);
      // A picked area (or each area under it) is searched with its own size; otherwise the text says where.
      const picked = eachSubArea && loc.children.length ? loc.children : loc.region ? [loc.region] : [];
      setJob(
        await salesAgentApi.discover({
          query,
          radiusKm,
          source,
          grid,
          cellKm,
          expand,
          country: loc.country,
          areas: !picked.length && areaList.length ? areaList : undefined,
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

  const placePicked = !!loc.region || (eachSubArea && loc.children.length > 0);
  return (
    <section className="sa-panel">
      <form className="sa-form" onSubmit={discover}>
        <div className="sa-form sa-inline">
          <label className="sa-grow">
            {placePicked ? 'What (in the picked area)' : areas.trim() ? 'What (areas below)' : 'What and where'}
            <input
              className="input"
              required
              placeholder={placePicked || areas.trim() ? 'insurance agent' : 'insurance agent ahmedabad'}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </label>
          <label>
            Radius (km){placePicked ? ' — auto' : ''}
            <input
              className="input"
              type="number"
              min={1}
              disabled={placePicked}
              value={radiusKm}
              onChange={e => setRadiusKm(Number(e.target.value))}
            />
          </label>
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
          {running ? (
            <button className="btn" type="button" onClick={stop}>
              <Square size={14} /> Stop
            </button>
          ) : (
            <button className="btn btn-primary" type="submit">
              <Search size={14} /> Search
            </button>
          )}
        </div>
        <div className="sa-form sa-inline">
          <label className="sa-check">
            <input type="checkbox" checked={grid} onChange={e => setGrid(e.target.checked)} /> Grid search: split the
            radius into cells of
          </label>
          <input
            className="input"
            type="number"
            min={1}
            aria-label="Grid cell size in km"
            style={{ width: 70 }}
            value={cellKm}
            disabled={!grid}
            onChange={e => setCellKm(Number(e.target.value))}
          />
          <span>km</span>
          <label className="sa-check">
            <input type="checkbox" checked={expand} onChange={e => setExpand(e.target.checked)} /> Also search similar
            words (LIC agent, bima agent…)
          </label>
        </div>
        <LocationPicker value={loc} onChange={setLoc} />
        <label className="sa-check">
          <input
            type="checkbox"
            checked={eachSubArea}
            disabled={!loc.children.length}
            onChange={e => setEachSubArea(e.target.checked)}
          />{' '}
          Search each of the {loc.children.length || ''} areas under{' '}
          {loc.region?.name ?? 'the country'} one by one (most complete)
        </label>
        <label>
          Areas or pincodes to sweep (optional, one per line or comma separated)
          <textarea
            className="input"
            rows={2}
            placeholder={'Bopal, Satellite, Naranpura\n380015\nSurat'}
            value={areas}
            onChange={e => setAreas(e.target.value)}
          />
        </label>
      </form>
      <p className="sa-help">
        Pick a country, then narrow down to a state, district, taluka/county or town; the search then covers that
        area by itself (no radius needed). Or leave it at the country and type the place: "insurance agent
        ahmedabad". "All sources" tries every source, biggest free allowance first, and moves on when one is out of quota.
        Grid search finds far more (each source caps results per search) but uses one search per cell. "Google web
        search" finds businesses with a website but no map listing. A business already in the list (same place,
        website, phone or name) is never added twice. Searches run in the background; you can leave this page.
      </p>
      {job && (job.running || job.result) && <p className="sa-notice">{summary(job)}</p>}
      {(error || job?.error) && (
        <p className="sa-error" role="alert">
          {error || job?.error}
        </p>
      )}
      <div className="sa-table-wrap">
        <table className="sa-table">
          <thead>
            <tr>
              <th>Business</th>
              <th>Phone</th>
              <th>Website</th>
              <th>Signals</th>
            </tr>
          </thead>
          <tbody>
            {companies?.map(c => (
              <tr key={c.id}>
                <td>
                  {c.name}
                  <div className="sa-muted">{c.location}</div>
                </td>
                <td>{c.phone ? `+${c.phone}` : ''}</td>
                <td className="sa-ellipsis">{c.website}</td>
                <td>
                  {c.profiledAt || !c.website ? (
                    c.signals.map(s => (
                      <span key={s.code} className="sa-chip" title={s.detail}>
                        {s.code.toLowerCase().replace(/_/g, ' ')}
                      </span>
                    ))
                  ) : (
                    <span className="sa-muted">not read yet</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
