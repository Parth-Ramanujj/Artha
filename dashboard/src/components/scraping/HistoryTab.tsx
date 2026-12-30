import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import type { ScrapeJob } from '../../types/scraping';
import { JobView } from './JobView';

const KIND_LABEL: Record<ScrapeJob['kind'], string> = {
  scrape: 'One page',
  crawl: 'Whole site',
  batch: 'URL list',
  table: 'Table',
  auto: 'Any link',
  search: 'Search',
  map: 'Site map',
  agent: 'AI browser',
  research: 'Research',
  profile: 'Profiles',
};

/** Past and running scrapes; the newest 100 are kept. */
export function HistoryTab() {
  const [jobs, setJobs] = useState<ScrapeJob[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    scrapingApi
      .jobs()
      .then(setJobs)
      .catch((err: Error) => setError(err.message));
  }, []);
  useEffect(load, [load]);

  const remove = async (job: ScrapeJob) => {
    if (!window.confirm(`Delete this scrape and the pages it saved? This cannot be undone.`)) return;
    setError(null);
    try {
      await scrapingApi.remove(job.id);
      if (openId === job.id) setOpenId(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete');
    }
  };

  return (
    <section className="sa-panel">
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {jobs && !jobs.length && <p className="sa-empty">Nothing scraped yet. Start with the One page tab.</p>}
      {!!jobs?.length && (
        <div className="sa-table-wrap">
          <table className="sa-table">
            <thead>
              <tr>
                <th>When</th>
                <th>What</th>
                <th>Target</th>
                <th>Result</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {jobs.map(j => (
                <tr key={j.id}>
                  <td>{new Date(j.createdAt).toLocaleString()}</td>
                  <td>{KIND_LABEL[j.kind]}</td>
                  <td>
                    <div className="sa-ellipsis sc-wide" title={j.target}>
                      {j.target}
                    </div>
                  </td>
                  <td>
                    {j.status === 'running'
                      ? 'Running…'
                      : j.status === 'done'
                        ? `${j.done} ${j.kind === 'agent' ? 'steps' : j.kind === 'profile' ? 'profiles' : 'pages'}`
                        : j.status}
                    {j.error && <div className="sa-error sa-ellipsis sc-wide">{j.error}</div>}
                  </td>
                  <td>
                    <div className="sa-row-actions">
                      <button type="button" className="btn btn-secondary" onClick={() => setOpenId(j.id)}>
                        Open
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        aria-label={`Delete scrape of ${j.target}`}
                        onClick={() => void remove(j)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {openId && <JobView key={openId} jobId={openId} onFinished={load} />}
    </section>
  );
}
