import { useCallback, useEffect, useState } from 'react';
import { Ban, Plus, Send, Trash2 } from 'lucide-react';
import { salesAgentApi } from '../../services/api';
import type { NewProspect, SalesProspect } from '../../types/salesAgent';
import { FilterPills } from './FilterPills';
import { ShowMore } from './ShowMore';
import { usePages } from './usePages';

const STATUSES = [
  { value: '', label: 'All' },
  { value: 'found', label: 'Found' },
  { value: 'new', label: 'New' },
  { value: 'queued', label: 'Queued' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'replied', label: 'Replied' },
  { value: 'lost', label: 'Lost' },
  { value: 'opted_out', label: 'Opted out' },
  { value: 'write_failed', label: 'Could not write or send' },
];
/** Outreach starts, or starts again, from these. */
const STARTABLE = ['found', 'write_failed'];

/** One prospect per line: name, business, phone, email (comma separated; phone or email required). */
function parseLines(text: string): NewProspect[] {
  return text
    .split('\n')
    .map(l => l.split(',').map(s => s.trim()))
    .filter(cols => cols.some(Boolean))
    .map(([name, companyName, phone, email]) => ({ name, companyName, phone, email }));
}

/** "discover:osm" -> "Found (osm)", "manual" -> "Added by hand". */
function sourceLabel(source: string): string {
  if (source.startsWith('discover:')) return `Found (${source.slice(9)})`;
  return source === 'manual' ? 'Added by hand' : source;
}

export function ProspectsTab({ onChange }: { onChange: () => void }) {
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [find, setFind] = useState('');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [starting, setStarting] = useState(false);

  // The server searches all prospects, once the typing pauses.
  useEffect(() => {
    const timer = setTimeout(() => setQ(find.trim()), 300);
    return () => clearTimeout(timer);
  }, [find]);
  const fetchPage = useCallback((page: number) => salesAgentApi.prospects(page, status, q), [status, q]);
  const { rows: shown, total, reload: load, more } = usePages(fetchPage, setError);

  const add = async () => {
    setError(null);
    try {
      const res = await salesAgentApi.addProspects(parseLines(text));
      setNotice(
        `Added ${res.added}, skipped ${res.skipped - res.invalid} already listed or opted out, ${res.invalid} without a working phone or email.`,
      );
      setText('');
      load();
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add prospects');
    }
  };

  const start = async (ids: string[]) => {
    setStarting(true);
    setError(null);
    setNotice(null);
    try {
      let started = 0;
      // The server takes up to 200 at a time.
      for (let i = 0; i < ids.length; i += 200) {
        started += (await salesAgentApi.startOutreach(ids.slice(i, i + 200))).started;
      }
      setNotice(`Started ${started}. The agent writes to them in its next cycles; "Run now" does it at once.`);
      setPicked(new Set());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start outreach');
    } finally {
      setStarting(false);
      load();
      onChange();
    }
  };

  const optOut = async (p: SalesProspect) => {
    if (!window.confirm(`Never message ${p.name || p.companyName || 'this prospect'} again?`)) return;
    try {
      await salesAgentApi.optOutProspect(p.id);
      load();
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not opt out');
    }
  };

  const remove = async (p: SalesProspect) => {
    const name = p.name || p.companyName || 'this prospect';
    if (!window.confirm(`Delete ${name} with all messages and replies? This cannot be undone.`)) return;
    try {
      await salesAgentApi.removeProspect(p.id);
      load();
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete');
    }
  };

  const startable = (shown ?? []).filter(p => STARTABLE.includes(p.status));
  const chosen = startable.filter(p => picked.has(p.id)).map(p => p.id);
  const pick = (ids: string[], on: boolean) =>
    setPicked(prev => new Set(on ? [...prev, ...ids] : [...prev].filter(id => !ids.includes(id))));
  return (
    <section className="sa-panel">
      <div className="sa-toolbar">
        <FilterPills label="Show prospects" options={STATUSES} value={status} onChange={setStatus} />
        <input
          className="input sa-search sa-push-right"
          type="search"
          aria-label="Search prospects"
          placeholder="Search name, phone, email"
          value={find}
          onChange={e => setFind(e.target.value)}
        />
      </div>
      <details className="sa-more">
        <summary>
          <Plus size={14} aria-hidden /> Add prospects by hand
        </summary>
        <div className="sa-form">
          <label>
            Add prospects, one per line: name, business, phone with country code, email
            <textarea
              className="input"
              rows={3}
              placeholder="Asha Shah, Smile Dental, +91 98765 43210, asha@smiledental.in"
              value={text}
              onChange={e => setText(e.target.value)}
            />
          </label>
          <div>
            <button className="btn btn-primary" disabled={!text.trim()} onClick={add}>
              <Plus size={14} /> Add
            </button>
          </div>
        </div>
      </details>
      {notice && <p className="sa-notice">{notice}</p>}
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {startable.length > 0 && (
        <div className="sa-toolbar">
          <label className="sa-check">
            <input
              type="checkbox"
              checked={chosen.length === startable.length}
              onChange={e =>
                pick(
                  startable.map(p => p.id),
                  e.target.checked,
                )
              }
            />
            Select all {startable.length} you can start
          </label>
          <button className="btn btn-primary" disabled={!chosen.length || starting} onClick={() => void start(chosen)}>
            <Send size={14} /> {starting ? 'Starting…' : `Start outreach${chosen.length ? ` (${chosen.length})` : ''}`}
          </button>
          <span className="sa-muted">They get no message until you start them.</span>
        </div>
      )}
      <div className="sa-table-wrap">
        <table className="sa-table">
          <thead>
            <tr>
              <th aria-label="Select" />
              <th>Name / business</th>
              <th>Phone</th>
              <th>Email</th>
              <th>Status</th>
              <th>Source</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {shown?.map(p => (
              <tr key={p.id}>
                <td>
                  {STARTABLE.includes(p.status) && (
                    <input
                      type="checkbox"
                      aria-label={`Select ${p.name || p.companyName || p.phone || p.email}`}
                      checked={picked.has(p.id)}
                      onChange={e => pick([p.id], e.target.checked)}
                    />
                  )}
                </td>
                <td>
                  {p.name || p.companyName || '—'}
                  {p.name && <div className="sa-muted">{p.companyName}</div>}
                </td>
                <td>{p.phone ? `+${p.phone}` : ''}</td>
                <td>{p.email}</td>
                <td>
                  <span className="sa-chip">{STATUSES.find(s => s.value === p.status)?.label ?? p.status}</span>
                  {p.channel && <span className={`sa-chip ${p.channel}`}>{p.channel}</span>}
                </td>
                <td className="sa-muted">{sourceLabel(p.source)}</td>
                <td>
                  {p.status !== 'opted_out' && (
                    <button
                      className="btn btn-icon btn-ghost"
                      aria-label="Never message again"
                      title="Never message again"
                      onClick={() => void optOut(p)}
                    >
                      <Ban size={14} />
                    </button>
                  )}
                  <button
                    className="btn btn-icon btn-ghost btn-danger"
                    aria-label="Delete prospect"
                    onClick={() => remove(p)}
                  >
                    <Trash2 size={14} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown?.length === 0 && (
          <p className="sa-empty">
            {q || status ? 'No prospects match.' : 'No prospects yet. Use Find businesses, or add them by hand above.'}
          </p>
        )}
        <ShowMore shown={shown?.length ?? 0} total={total} onMore={more} />
      </div>
    </section>
  );
}
