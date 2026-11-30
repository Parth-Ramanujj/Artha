import { useCallback, useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { salesAgentApi } from '../../services/api';
import type { NewProspect, SalesProspect } from '../../types/salesAgent';
import { FilterPills } from './FilterPills';

const STATUSES = [
  { value: '', label: 'All' },
  { value: 'new', label: 'New' },
  { value: 'queued', label: 'Queued' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'replied', label: 'Replied' },
  { value: 'lost', label: 'Lost' },
  { value: 'opted_out', label: 'Opted out' },
  { value: 'write_failed', label: 'Could not write' },
];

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
  const [rows, setRows] = useState<SalesProspect[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [find, setFind] = useState('');

  const load = useCallback(() => {
    salesAgentApi
      .prospects(status || undefined)
      .then(setRows)
      .catch((err: Error) => setError(err.message));
  }, [status]);
  useEffect(load, [load]);

  const add = async () => {
    setError(null);
    try {
      const res = await salesAgentApi.addProspects(parseLines(text));
      setNotice(`Added ${res.added}, skipped ${res.skipped} (duplicates or no phone/email).`);
      setText('');
      load();
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add prospects');
    }
  };

  const remove = async (p: SalesProspect) => {
    if (!window.confirm(`Delete ${p.name || p.companyName || 'this prospect'}? This cannot be undone.`)) return;
    try {
      await salesAgentApi.removeProspect(p.id);
      load();
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete');
    }
  };

  const q = find.trim().toLowerCase();
  const shown = q
    ? rows?.filter(p => [p.name, p.companyName, p.phone, p.email].some(v => v?.toLowerCase().includes(q)))
    : rows;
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
      <div className="sa-table-wrap">
        <table className="sa-table">
          <thead>
            <tr>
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
                  {p.name || p.companyName || '—'}
                  {p.name && <div className="sa-muted">{p.companyName}</div>}
                </td>
                <td>{p.phone ? `+${p.phone}` : ''}</td>
                <td>{p.email}</td>
                <td>
                  <span className="sa-chip">{p.status.replace('_', ' ')}</span>
                  {p.channel && <span className={`sa-chip ${p.channel}`}>{p.channel}</span>}
                </td>
                <td className="sa-muted">{sourceLabel(p.source)}</td>
                <td>
                  <button className="btn btn-icon btn-ghost btn-danger" aria-label="Delete prospect" onClick={() => remove(p)}>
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
      </div>
    </section>
  );
}
