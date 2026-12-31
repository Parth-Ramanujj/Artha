import { useEffect, useState } from 'react';
import { salesAgentApi } from '../../services/api';
import type { SalesCompany, SalesSearch } from '../../types/salesAgent';

const ALL = 'all';
const PER_PAGE = 20;

function title(s: SalesSearch): string {
  return [s.business || s.query, s.place].filter(Boolean).join(' — ') || 'Search (no details saved)';
}

/**
 * Every Discover search on the left; the businesses the picked one found on the right.
 * `refreshKey` changes while a search runs, so its list fills in live.
 */
export function SearchHistory({ refreshKey }: { refreshKey: number }) {
  const [searches, setSearches] = useState<SalesSearch[] | null>(null);
  const [picked, setPicked] = useState<string>(ALL);
  const [companies, setCompanies] = useState<SalesCompany[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [page, setPage] = useState(1);

  useEffect(() => {
    salesAgentApi
      .searches()
      .then(list => {
        setSearches(list);
        // Open the newest search the first time, so a fresh search shows its own results.
        setPicked(p => (p === ALL && list[0] && refreshKey > 0 ? list[0].id : p));
      })
      .catch((err: Error) => setError(err.message));
  }, [refreshKey]);

  useEffect(() => {
    const load = picked === ALL ? salesAgentApi.companies() : salesAgentApi.searchCompanies(picked);
    load
      .then(list => {
        setCompanies(list);
        setPage(1);
      })
      .catch((err: Error) => setError(err.message));
  }, [picked, refreshKey, reload]);

  useEffect(() => {
    if (reload)
      salesAgentApi
        .searches()
        .then(setSearches)
        .catch((err: Error) => setError(err.message));
  }, [reload]);

  /** Downloads all searches (or just `id`) as one .xlsx, a sheet per search. */
  const download = async (id?: string) => {
    setBusy(true);
    setError(null);
    try {
      const url = URL.createObjectURL(await salesAgentApi.exportSearches(id));
      const a = document.createElement('a');
      a.href = url;
      a.download = `businesses-${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id?: string) => {
    const what = id ? 'this search and the businesses it found' : 'ALL finished searches and the businesses they found';
    if (!window.confirm(`Delete ${what}? Download the Excel first — this cannot be undone.`)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await salesAgentApi.deleteSearches(id);
      setNotice(`Deleted ${r.searches} search(es), ${r.companies} businesses, ${r.prospects} uncontacted prospects.`);
      setPicked(ALL);
      setReload(n => n + 1);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const current = searches?.find(s => s.id === picked);
  const pages = Math.max(1, Math.ceil((companies?.length ?? 0) / PER_PAGE));
  const shown = companies?.slice((page - 1) * PER_PAGE, page * PER_PAGE);
  return (
    <div className="sa-history">
      <nav className="sa-history-list" aria-label="Searches">
        <div className="sa-actions">
          <button className="btn" type="button" disabled={busy || !searches?.length} onClick={() => download()}>
            Export all (.xlsx)
          </button>
          <button className="btn" type="button" disabled={busy || !searches?.length} onClick={() => remove()}>
            Delete all
          </button>
        </div>
        <button
          type="button"
          className={`sa-history-item${picked === ALL ? ' active' : ''}`}
          onClick={() => setPicked(ALL)}
        >
          <strong>All businesses</strong>
          <span className="sa-muted">latest 500</span>
        </button>
        {searches?.map(s => (
          <button
            key={s.id}
            type="button"
            className={`sa-history-item${picked === s.id ? ' active' : ''}`}
            onClick={() => setPicked(s.id)}
          >
            <strong>{title(s)}</strong>
            <span className="sa-muted">
              {new Date(s.createdAt).toLocaleString()} ·{' '}
              {s.running ? 'running…' : s.error ? 'failed' : `${s.added ?? 0} new of ${s.found ?? 0}`}
            </span>
          </button>
        ))}
        {searches?.length === 0 && <p className="sa-muted">No searches yet.</p>}
      </nav>
      <div className="sa-history-detail">
        {current && (
          <p className="sa-muted">
            "{current.query}" · {current.source ?? 'osm'}
            {current.radiusKm ? ` · ${current.radiusKm} km` : ''}
            {current.error ? ` · ${current.error}` : ''}. Businesses already found by an earlier search stay under that
            search.
          </p>
        )}
        {current && (
          <div className="sa-actions">
            <button className="btn" type="button" disabled={busy} onClick={() => download(current.id)}>
              Export (.xlsx)
            </button>
            <button className="btn" type="button" disabled={busy || current.running} onClick={() => remove(current.id)}>
              Delete
            </button>
          </div>
        )}
        {notice && <p className="sa-muted">{notice}</p>}
        {error && (
          <p className="sa-error" role="alert">
            {error}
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
              {shown?.map(c => (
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
          {companies?.length === 0 && <p className="sa-muted">No businesses in this search.</p>}
          {!!companies?.length && companies.length > PER_PAGE && (
            <div className="sa-actions" role="navigation" aria-label="Pages">
              <button className="btn" type="button" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>
                Previous
              </button>
              <span className="sa-muted">
                Page {page} of {pages} · {companies.length} businesses
              </span>
              <button className="btn" type="button" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>
                Next
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
